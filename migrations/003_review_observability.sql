ALTER TABLE accounts ADD COLUMN last_synced_at timestamptz;
ALTER TABLE messages ADD COLUMN decision_reason text;
