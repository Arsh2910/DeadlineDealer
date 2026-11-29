import type { Item } from './store.js';
export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
}
export function dashboard(items: Item[], csrf: string, connected: boolean, busy: boolean, status: string) {
  const h = escapeHtml;
  const token = `<input type="hidden" name="csrf" value="${h(csrf)}">`;
  const targets = items.filter(i=>i.state==='SYNCED').map(i=>`<option value="${h(i.id)}">${h(i.extraction?.title)} — ${h(i.extraction?.due_datetime)}</option>`).join('');
  const card = (i: Item) => `<article><header><h3>${h(i.extraction?.title || i.subject || 'Message awaiting extraction')}</h3><span>${h(i.state)}</span></header>
    <p>${h(i.extraction?.due_datetime || 'No resolved deadline')} · ${h(i.extraction?.action || 'Unclassified')}</p>
    ${i.extraction?.source_quote ? `<blockquote>${h(i.extraction.source_quote)}</blockquote>`:''}
    ${i.extraction ? `<small>Deadline confidence ${i.extraction.deadline_confidence} · Relevance ${i.extraction.relevance_confidence}</small>`:''}
    ${i.extraction?.ambiguity_reason ? `<p>${h(i.extraction.ambiguity_reason)}</p>`:''}
    ${i.error ? `<p role="alert">${h(i.error)} Attempt ${i.attempts}/5.</p>`:''}
    <p><a href="https://mail.google.com/mail/u/0/#all/${encodeURIComponent(i.id)}" target="_blank" rel="noreferrer">Open email</a></p>
    ${['REVIEW','REJECTED','FAILED'].includes(i.state) ? `<form method="post" action="/review/${encodeURIComponent(i.id)}">${token}
      ${i.extraction?.action && i.extraction.action!=='cancellation' ? `<label>Due time (ISO 8601 with offset)<input name="due" placeholder="2026-12-10T17:00:00+05:30" value="${h(i.extraction.due_datetime)}"></label>`:''}
      ${i.extraction?.action && i.extraction.action!=='new' ? `<label>Existing deadline to change<select name="targetId" required><option value="">Select deadline</option>${targets}</select></label>`:''}
      <div class="actions">${i.extraction?.action ? '<button name="choice" value="approve">Approve Calendar change</button>':''}<button name="choice" value="reject" formnovalidate>Reject</button><button name="choice" value="retry" formnovalidate>Retry</button></div></form>`:''}</article>`;
  const section = (title:string, selected:Item[], empty:string) => `<section><h2>${title} <small>${selected.length}</small></h2>${selected.length ? selected.map(card).join(''):`<p class="empty">${empty}</p>`}</section>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DeadlineDealer</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f6f7f9;color:#182536;font:16px/1.5 system-ui,sans-serif}main{max-width:960px;margin:auto;padding:28px 20px}h1{margin-bottom:4px}h2{margin-top:32px}h3{margin:0;font-size:18px}a{color:#185a9d}article{background:white;border:1px solid #d6dde5;border-radius:8px;padding:20px;margin:14px 0}header,.actions,nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap}header{justify-content:space-between}header span{font-size:12px;font-weight:700}p{overflow-wrap:anywhere}small{color:#526171}blockquote{border-left:3px solid #8aabc9;margin:16px 0;padding-left:16px}label{display:block;margin:14px 0}input,select{display:block;width:100%;padding:10px;border:1px solid #aebbc9;border-radius:4px;font:inherit}button{padding:10px 14px;border:1px solid #7c91a6;background:#fff;color:#123c60;border-radius:4px;cursor:pointer;font:inherit}button:hover{background:#e9f0f7}:focus-visible{outline:3px solid #da8700;outline-offset:3px}.status,.empty{color:#526171}details{margin-top:28px}summary{cursor:pointer}@media(max-width:550px){main{padding:16px}article{padding:16px}.actions button{width:100%}}
  </style></head><body><main><h1>DeadlineDealer</h1><p>Inbox deadlines, with the final say in your hands.</p><p class="status">${connected?'Google connected':'Google disconnected'} · ${busy?'Processing…':'Idle'} · ${h(status)}</p>
  <nav>${connected ? `<form method="post" action="/sync">${token}<button>Sync inbox</button></form>`:'<a href="/auth/google">Connect Google</a>'}<a href="/">Refresh status</a><a href="https://calendar.google.com/" target="_blank" rel="noreferrer">Open Calendar</a></nav>
  ${section('Needs review',items.filter(i=>i.state==='REVIEW'),'Nothing needs your decision yet.')}
  ${section('Calendar deadlines',items.filter(i=>i.state==='SYNCED'),'Approved deadlines will appear here.')}
  ${section('Processing and history',items.filter(i=>!['REVIEW','SYNCED'].includes(i.state)),'No emails processed yet.')}
  <details><summary>Connection and local data</summary><p>This app runs while your computer is on. Disconnect removes the saved Google token; it leaves existing Calendar events and local history. Clearing history removes local processing records; Gmail may be processed again. Existing Google Calendar events remain.</p>
  <form method="post" action="/disconnect">${token}<button>Disconnect Google</button></form><form method="post" action="/clear">${token}<button>Clear local processing history</button></form></details></main></body></html>`;
}
