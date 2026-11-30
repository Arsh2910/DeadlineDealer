CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  google_sub text NOT NULL UNIQUE,
  credentials text,
  connected boolean NOT NULL DEFAULT true,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  preferences jsonb NOT NULL DEFAULT '{"relevantCategories":["assignment","exam","internship","hackathon","scholarship","registration","university_event"],"blockedCategories":["shopping"]}',
  history_id text,
  calendar_id text,
  next_sync_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  csrf text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE oauth_attempts (
  state_hash text PRIMARY KEY,
  binding_hash text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE messages (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmail_id text NOT NULL,
  thread_id text,
  subject text NOT NULL DEFAULT '',
  extraction jsonb,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','READY','REVIEW','REJECTED','SYNCED','APPLIED','FAILED','SKIPPED')),
  error_code text,
  error_stage text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(account_id,gmail_id),
  UNIQUE(account_id,id)
);
CREATE INDEX messages_account_status ON messages(account_id,status,created_at DESC);
CREATE TABLE deadlines (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source_message_id uuid NOT NULL UNIQUE,
  title text NOT NULL,
  due_at timestamptz NOT NULL,
  timezone text NOT NULL,
  quote text NOT NULL,
  event_id text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','ACTIVE','CANCELLED')),
  version integer NOT NULL DEFAULT 1,
  UNIQUE(account_id,id),
  UNIQUE(account_id,event_id),
  FOREIGN KEY(account_id,source_message_id) REFERENCES messages(account_id,id) ON DELETE CASCADE
);
CREATE INDEX deadlines_account_date ON deadlines(account_id,due_at);
CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('INGEST','EXTRACT','CALENDAR')),
  message_id uuid,
  deadline_id uuid,
  operation text CHECK(operation IN ('new','extension','cancellation')),
  target_version integer,
  dedupe_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','RUNNING','DONE','DEAD')),
  attempts integer NOT NULL DEFAULT 0,
  run_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_until timestamptz,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(account_id,message_id) REFERENCES messages(account_id,id) ON DELETE CASCADE,
  FOREIGN KEY(account_id,deadline_id) REFERENCES deadlines(account_id,id) ON DELETE CASCADE
);
CREATE INDEX jobs_claim ON jobs(status,run_at,lease_until);
CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  message_id uuid,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
