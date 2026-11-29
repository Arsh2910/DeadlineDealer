import type { gmail_v1, calendar_v3 } from 'googleapis';
import { normalizeGmailMessage } from '../gmail/normalize-message.js';
import { extractDeadline } from '../extraction/extraction-service.js';
import { deadlineExtractionSchema, type DeadlineExtraction } from '../extraction/deadline-extraction.schema.js';
import { deriveExtractionDecision } from '../extraction/decision.js';
import { buildDeadlineEvent, ensureDeadlineCalendar, upsertDeadlineEvent } from '../calendar/calendar-service.js';
import { LocalStore, type Item } from './store.js';

export function safeDecision(extraction: DeadlineExtraction, now = Date.now()) {
  const decision = deriveExtractionDecision(extraction);
  if (decision === 'AUTO_ADD' && extraction.due_datetime &&
      (Date.parse(extraction.due_datetime) <= now || Date.parse(extraction.due_datetime) > now + 366 * 86400000 || extraction.ambiguity_reason)) return 'NEEDS_REVIEW';
  return decision;
}

export class InboxWorker {
  busy = false;
  lastRun: string | null = null;
  lastError: string | null = null;
  constructor(readonly store: LocalStore, private gmail: gmail_v1.Gmail,
    private calendar: calendar_v3.Calendar, private timezone: string,
    private extract: typeof extractDeadline = extractDeadline) {}

  async exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('Processing is already running; try again shortly');
    this.busy = true;
    try { return await action(); } finally { this.busy = false; }
  }
  async poll() {
    if (this.busy) return;
    await this.exclusive(async () => {
      this.lastError = null;
      try {
        // Fix a recovery window on first run; paginate it fully on every scan.
        let since = this.store.setting('scanSince');
        if (!since) {
          since = String(Math.floor(Date.now()/1000) - 7*86400);
          this.store.setSetting('scanSince', since);
        }
        let pageToken: string | undefined;
        do {
          const result = await this.gmail.users.messages.list({userId:'me', labelIds:['INBOX'],
            q:`after:${since}`, maxResults:100, pageToken});
          for (const message of result.data.messages ?? []) if (message.id) this.store.discover(message.id);
          pageToken = result.data.nextPageToken ?? undefined;
        } while (pageToken);
        // Advance only after a complete scan, with overlap for in-flight delivery.
        this.store.setSetting('scanSince', String(Math.floor(Date.now()/1000)-3600));
        const pending = this.store.list().filter(item => ['PENDING','READY'].includes(item.state) && item.nextAttempt <= Date.now());
        const batchSize = Number(process.env.GMAIL_MAX_RESULTS ?? 1);
        for (const item of pending.slice(0, batchSize)) {
          try {
            if (!item.extraction) await this.classify(item);
            const current = this.store.get(item.id)!;
            if (current.state === 'READY') await this.deliver(current);
          } catch {
            const current = this.store.get(item.id)!;
            const attempts = current.attempts + 1;
            this.store.update(item.id, { attempts, state: attempts >= 5 ? 'FAILED' : current.state,
              nextAttempt: Date.now() + Math.min(3600000, 30000 * 2 ** (attempts-1)),
              error: 'Processing failed. Check Ollama, Google access and connectivity; retry after correcting the cause.' });
          }
        }
      } catch {
        this.lastError = 'Inbox discovery failed. Check connectivity or reconnect Google.';
      } finally { this.lastRun = new Date().toISOString(); }
    });
  }
  private async classify(item: Item) {
    const response = await this.gmail.users.messages.get({userId:'me',id:item.id,format:'full'});
    const email = normalizeGmailMessage(response.data);
    if (!email.bodyText.trim()) {
      this.store.update(item.id,{subject:email.subject,state:'REJECTED'}); return;
    }
    const extraction = await this.extract({preferences:{relevantCategories:['assignment','exam','internship','hackathon','scholarship','registration','university_event'],blockedCategories:['shopping']},
      email:{subject:email.subject,body:email.bodyText.slice(0,12000),receivedAt:email.receivedAt,userTimezone:this.timezone}});
    if (email.bodyText.length>12000 && extraction.action) extraction.ambiguity_reason='Long email was truncated; verify against the original before approval.';
    if (extraction.source_quote && !email.bodyText.includes(extraction.source_quote)) {
      extraction.ambiguity_reason = 'Evidence quote could not be verified against the source email.';
    }
    let decision = safeDecision(extraction);
    // Identical title/date announcements need review rather than a second event.
    if (decision === 'AUTO_ADD' && this.store.list().some(old => old.state === 'SYNCED' &&
      old.extraction?.title?.toLowerCase() === extraction.title?.toLowerCase() && old.extraction?.due_datetime === extraction.due_datetime)) decision = 'NEEDS_REVIEW';
    this.store.update(item.id,{subject:email.subject,extraction,state:decision==='AUTO_ADD'?'READY':decision==='REJECT'?'REJECTED':'REVIEW',error:null});
  }
  private async deliver(item: Item) {
    const extraction = item.extraction!;
    if (extraction.action === 'cancellation') {
      const target = item.targetId ? this.store.get(item.targetId) : null;
      if (!target?.calendarId || !target.eventId) throw new Error('Choose a synced deadline');
      try { await this.calendar.events.delete({calendarId:target.calendarId,eventId:target.eventId}); }
      catch (error) {
        const status = (error as {response?:{status?:number}})?.response?.status;
        if (status !== 404 && status !== 410) throw error;
      }
      this.store.update(target.id,{state:'CANCELLED'});
      this.store.update(item.id,{state:'APPLIED',error:null}); return;
    }
    const target = item.targetId ? this.store.get(item.targetId) : null;
    if (extraction.action === 'extension' && (!target?.calendarId || !target.eventId)) throw new Error('Choose a synced deadline');
    const calendarId = target?.calendarId ?? await ensureDeadlineCalendar(this.calendar,this.timezone);
    const event = buildDeadlineEvent(target?.id ?? item.id,{...extraction,action:'new'});
    if (target?.eventId) event.id = target.eventId;
    const eventId = await upsertDeadlineEvent(this.calendar,calendarId,event);
    if (target) this.store.update(target.id,{extraction:{...extraction,action:'new'},state:'SYNCED'});
    this.store.update(item.id,{state:target?'APPLIED':'SYNCED',calendarId,eventId,error:null});
  }
  async review(id: string, input: {choice:'approve'|'reject'|'retry'; due?:string; targetId?:string}) {
    return this.exclusive(async () => {
      const item = this.store.get(id);
      if (!item || !['REVIEW','REJECTED','FAILED'].includes(item.state)) throw new Error('This item cannot be reviewed');
      if (input.choice === 'reject') { this.store.update(id,{state:'REJECTED'}); return; }
      if (input.choice === 'retry') {
        this.store.update(id,{state:item.extraction?'REVIEW':'PENDING',attempts:0,nextAttempt:0,error:null}); return;
      }
      if (!item.extraction?.action) throw new Error('No actionable deadline; retry extraction instead');
      const extraction = deadlineExtractionSchema.parse({...item.extraction,due_datetime:input.due || item.extraction.due_datetime,
        timezone:input.due ? this.timezone : item.extraction.timezone});
      if (extraction.action !== 'cancellation' && (!extraction.due_datetime || Date.parse(extraction.due_datetime)<=Date.now())) throw new Error('Enter a future ISO date/time with offset');
      if (extraction.action !== 'new') {
        const target = input.targetId && this.store.get(input.targetId);
        if (!target || target.state !== 'SYNCED' || target.id===id) throw new Error('Select an existing synced deadline');
      }
      this.store.update(id,{extraction,targetId:extraction.action==='new'?null:input.targetId!,state:'READY',attempts:0,nextAttempt:0,error:null});
      // READY is durable before making the external API call.
      try { await this.deliver(this.store.get(id)!); }
      catch { this.store.update(id,{nextAttempt:Date.now()+30000,error:'Calendar update failed; queued for retry.'}); }
    });
  }
}
