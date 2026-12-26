CREATE TABLE IF NOT EXISTS pairing_tokens (
  token_hash TEXT PRIMARY KEY,
  guest_external_id TEXT NOT NULL,
  created_by_uid TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  claimed_at INTEGER
);

CREATE TABLE IF NOT EXISTS customer_consents (
  guest_external_id TEXT PRIMARY KEY,
  consent_status TEXT NOT NULL CHECK (consent_status IN ('opted_in', 'revoked')),
  consented_at INTEGER,
  revoked_at INTEGER,
  customer_origin TEXT NOT NULL,
  onesignal_verified_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS push_outbox (
  event_id TEXT PRIMARY KEY,
  guest_external_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_push_outbox_pending
  ON push_outbox(status, created_at);
