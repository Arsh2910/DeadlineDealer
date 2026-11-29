import { afterEach, describe, expect, it, vi } from 'vitest';
import type { gmail_v1, calendar_v3 } from 'googleapis';
import { LocalStore } from './store.js';
import { InboxWorker, safeDecision } from './worker.js';
import { extractionFixtures } from '../extraction/fixtures.js';
import { dashboard } from './dashboard.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../calendar/calendar-service.js',async importOriginal=>({
  ...await importOriginal<typeof import('../calendar/calendar-service.js')>(),
  ensureDeadlineCalendar:vi.fn().mockResolvedValue('calendar'),
}));
const extraction={...extractionFixtures[0]!.expected,due_datetime:'2099-12-19T17:00:00+05:30'};
const stores: LocalStore[]=[];
afterEach(()=>{for(const store of stores.splice(0))store.close();vi.restoreAllMocks();});
function setup() {
  const store=new LocalStore(':memory:');stores.push(store);
  const list=vi.fn().mockResolvedValue({data:{messages:[{id:'msg'}]}});
  const get=vi.fn().mockResolvedValue({data:{id:'msg',internalDate:String(Date.now()),payload:{mimeType:'text/plain',headers:[{name:'subject',value:'Assignment'}],body:{data:Buffer.from(extraction.source_quote!).toString('base64url')}}}});
  const insert=vi.fn().mockResolvedValue({data:{id:'event'}});
  const update=vi.fn().mockResolvedValue({data:{id:'event'}});
  const remove=vi.fn().mockResolvedValue({});
  const gmail={users:{messages:{list,get}}} as unknown as gmail_v1.Gmail;
  const calendar={events:{insert,update,delete:remove}} as unknown as calendar_v3.Calendar;
  const extract=vi.fn().mockResolvedValue({...extraction});
  return {store,list,get,insert,update,remove,extract,worker:new InboxWorker(store,gmail,calendar,'Asia/Kolkata',extract)};
}
describe('local worker',()=>{
  it('persists discovery and does not extract a reviewed message twice',async()=>{
    const {worker,store,extract}=setup();
    await worker.poll();await worker.poll();
    expect(extract).toHaveBeenCalledTimes(1);
    expect(store.get('msg')?.state).toBe('REVIEW');
  });
  it('auto-adds resolved future deadlines and suppresses replay',async()=>{
    const {worker,store,extract,insert}=setup();
    extract.mockResolvedValue({...extraction,due_datetime:new Date(Date.now()+86400000*10).toISOString()});
    await worker.poll();await worker.poll();
    expect(store.get('msg')?.state).toBe('SYNCED');
    expect(extract).toHaveBeenCalledTimes(1);expect(insert).toHaveBeenCalledTimes(1);
  });
  it('retries Calendar without paying for extraction again',async()=>{
    const {worker,store,extract,insert}=setup();
    extract.mockResolvedValue({...extraction,due_datetime:new Date(Date.now()+86400000).toISOString()});
    insert.mockRejectedValueOnce(new Error('offline'));
    await worker.poll();
    expect(store.get('msg')?.state).toBe('READY');
    store.update('msg',{nextAttempt:0});await worker.poll();
    expect(extract).toHaveBeenCalledTimes(1);expect(insert).toHaveBeenCalledTimes(2);
    expect(store.get('msg')?.state).toBe('SYNCED');
  });
  it('requires explicit target selection and updates the existing event for extensions',async()=>{
    const {worker,store,insert}=setup();
    store.discover('old');store.update('old',{state:'SYNCED',extraction,calendarId:'calendar',eventId:'original-event'});
    store.discover('extension');store.update('extension',{state:'REVIEW',extraction:{...extraction,action:'extension'}});
    await expect(worker.review('extension',{choice:'approve'})).rejects.toThrow('Select an existing');
    await worker.review('extension',{choice:'approve',targetId:'old'});
    expect(insert.mock.calls[0]![0].requestBody.id).toBe('original-event');
    expect(store.get('extension')?.state).toBe('APPLIED');
  });
  it('applies cancellation only after approval',async()=>{
    const {worker,store,remove}=setup();
    store.discover('old');store.update('old',{state:'SYNCED',extraction,calendarId:'calendar',eventId:'old-event'});
    store.discover('cancel');store.update('cancel',{state:'REVIEW',extraction:{...extraction,action:'cancellation',due_datetime:null,timezone:null}});
    expect(remove).not.toHaveBeenCalled();
    await worker.review('cancel',{choice:'approve',targetId:'old'});
    expect(remove).toHaveBeenCalledWith({calendarId:'calendar',eventId:'old-event'});
    expect(store.get('old')?.state).toBe('CANCELLED');
  });
  it('stops automatic retries after five failures',async()=>{
    const {worker,store,extract}=setup();extract.mockRejectedValue(new Error('offline'));
    for(let i=0;i<5;i++){await worker.poll();store.update('msg',{nextAttempt:0});}
    await worker.poll();expect(extract).toHaveBeenCalledTimes(5);expect(store.get('msg')?.state).toBe('FAILED');
  });
  it('does not run concurrent polls',async()=>{
    const {worker,list}=setup();
    let release!:()=>void;
    list.mockImplementationOnce(()=>new Promise(resolve=>{release=()=>resolve({data:{messages:[]}});}));
    const first=worker.poll();await worker.poll();release();await first;
    expect(list).toHaveBeenCalledTimes(1);
  });
  it('requires review for past dates',()=>{
    expect(safeDecision({...extraction,due_datetime:'2020-01-01T10:00:00Z'})).toBe('NEEDS_REVIEW');
  });
});
it('retains processed records and scan position after reopening SQLite',()=>{
  const dir=mkdtempSync(join(tmpdir(),'deadline-db-'));const path=join(dir,'test.sqlite');
  try {
    const first=new LocalStore(path);first.discover('id');first.update('id',{state:'REJECTED'});first.setSetting('scanSince','123');first.close();
    const second=new LocalStore(path);expect(second.get('id')?.state).toBe('REJECTED');expect(second.setting('scanSince')).toBe('123');second.close();
  } finally {rmSync(dir,{recursive:true,force:true});}
});
it('escapes untrusted email text and supplies review forms',()=>{
  const {store}=setup();store.discover('id','<script>alert(1)</script>');store.update('id',{state:'REVIEW'});
  const html=dashboard(store.list(),'csrf-token',true,false,'Idle');
  expect(html).not.toContain('<script>');expect(html).toContain('&lt;script&gt;');expect(html).toContain('csrf-token');expect(html).toContain('No resolved deadline');
});
