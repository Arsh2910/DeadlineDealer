import { escapeHtml as h } from "../local/dashboard.js";
type ViewMessage = {
  id: string;
  gmail_id: string;
  subject: string;
  status: string;
  error_code: string | null;
  error_stage: string | null;
  extraction:
    | import("../extraction/deadline-extraction.schema.js").DeadlineExtraction
    | null;
};
type ViewDeadline = { id: string; title: string; due_at: Date; status: string };
export function view(
  messages: ViewMessage[],
  deadlines: ViewDeadline[],
  csrf: string,
  connected: boolean,
  enabled: boolean,
  settings: { timezone: string; preferences: unknown },
) {
  const token = `<input type="hidden" name="csrf" value="${h(csrf)}">`;
  const targets = deadlines
    .filter((d) => d.status === "ACTIVE")
    .map(
      (d) =>
        `<option value="${h(d.id)}">${h(d.title)} · ${h(d.due_at.toISOString())}</option>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DeadlineDealer</title><style>
  body{font:16px/1.5 system-ui;background:#f5f7f9;color:#1d2939;margin:0}main{max-width:950px;margin:auto;padding:24px}article{background:white;border:1px solid #ccd5df;padding:20px;margin:16px 0;border-radius:6px}h3{margin-top:0}button,input,select{font:inherit;padding:10px}button{cursor:pointer;margin:6px 6px 6px 0}input,select{box-sizing:border-box;width:100%;margin:8px 0}blockquote{margin:12px 0;border-left:3px solid #5680a4;padding-left:12px}a{color:#125a93}small{color:#526171}details{margin-top:24px}:focus-visible{outline:3px solid #b66a00}p{overflow-wrap:anywhere}@media(max-width:550px){main{padding:12px}article{padding:14px}}
  </style></head><body><main><h1>DeadlineDealer</h1><p>${connected ? "Google connected" : "Google disconnected"} · ${enabled ? "Background processing enabled" : "Processing disabled in configuration"}</p>
  <form method="post" action="/api/sync">${token}<button>Sync inbox</button></form><a href="/">Refresh</a> · <a href="/auth/google">Reconnect Google</a>
  <h2>Deadlines (${deadlines.length})</h2>${deadlines.map((d) => `<article><h3>${h(d.title)}</h3><p>${h(d.due_at.toISOString())} · ${h(d.status)}</p></article>`).join("") || "<p>No deadlines yet.</p>"}
  <h2>Messages and review (latest ${messages.length})</h2>${
    messages
      .map(
        (
          m,
        ) => `<article><h3>${h(m.extraction?.title || m.subject || "Awaiting email fetch")}</h3><p>${h(m.status)} · ${h(m.extraction?.action || "Unclassified")}</p><p>${h(m.extraction?.due_datetime || "No resolved deadline")}</p>${m.extraction?.source_quote ? `<blockquote>${h(m.extraction.source_quote)}</blockquote>` : ""}${m.extraction?.ambiguity_reason ? `<p>${h(m.extraction.ambiguity_reason)}</p>` : ""}${m.error_code ? `<p role="alert">${h(m.error_stage)}: ${h(m.error_code)}</p>` : ""}<a href="https://mail.google.com/mail/u/0/#all/${encodeURIComponent(m.gmail_id)}" rel="noreferrer" target="_blank">Open email</a>
  ${["REVIEW", "REJECTED", "FAILED"].includes(m.status) ? `<form method="post" action="/api/messages/${h(m.id)}/review">${token}${m.extraction?.action && m.extraction.action !== "cancellation" ? `<label>Due time with timezone offset<input name="due" value="${h(m.extraction.due_datetime)}" placeholder="2026-12-10T17:00:00+05:30"></label>` : ""}${m.extraction?.action && m.extraction.action !== "new" ? `<label>Existing deadline<select name="targetId"><option value="">Choose a deadline</option>${targets}</select></label>` : ""}${m.extraction?.action ? '<button name="choice" value="approve">Approve</button>' : ""}<button name="choice" value="reject">Reject</button><button name="choice" value="retry">Retry</button></form>` : ""}</article>`,
      )
      .join("") || "<p>No messages discovered yet.</p>"
  }
  <details><summary>Settings and connection</summary><form method="post" action="/api/preferences">${token}<label>Timezone<input name="timezone" value="${h(settings.timezone)}" required></label><label>Interests and blocked categories (JSON)<textarea name="preferences" rows="7" style="box-sizing:border-box;width:100%">${h(JSON.stringify(settings.preferences, null, 2))}</textarea></label><button>Save preferences</button></form><p>Disconnect revokes access and removes encrypted credentials while preserving history. Account deletion removes all database records; optionally delete the dedicated Calendar first.</p><form method="post" action="/api/logout">${token}<button>Sign out of this browser</button></form><form method="post" action="/api/disconnect">${token}<button>Disconnect Google</button></form><form method="post" action="/api/delete-account">${token}<label><input style="width:auto" type="checkbox" name="removeCalendar" value="true"> Delete dedicated Google Calendar too</label><button>Delete my account and stored data</button></form></details></main></body></html>`;
}
