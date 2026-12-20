-- Migration 0002: Additive peer-to-peer lending tables
-- Zero modifications to existing tables, columns, or indexes.

CREATE TABLE IF NOT EXISTS item_owners (
  item_id TEXT PRIMARY KEY REFERENCES items(id),
  owner_id TEXT NOT NULL REFERENCES users(id),
  owner_phone TEXT NOT NULL,
  pickup_location TEXT NOT NULL,
  pickup_lat REAL,
  pickup_lng REAL,
  description TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_item_owners_owner ON item_owners(owner_id);

CREATE TABLE IF NOT EXISTS lend_contacts (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  phone TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lend_requests (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id),
  lender_id TEXT NOT NULL REFERENCES users(id),
  receiver_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL
    CHECK (status IN ('LOCKED','PICKUP_SUBMITTED','LENT','RETURN_PENDING','RETURNED','CANCELLED','EXPIRED')),
  receiver_phone TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes >= 1 AND duration_minutes <= 2880),
  locked_at INTEGER NOT NULL,
  pickup_deadline INTEGER NOT NULL,
  pickup_photo_key TEXT,
  pickup_condition TEXT CHECK (pickup_condition IS NULL OR pickup_condition IN ('OK','MINOR_ISSUE','DAMAGED')),
  pickup_ai_status TEXT CHECK (pickup_ai_status IS NULL OR pickup_ai_status IN ('DONE','FAILED','SKIPPED')),
  pickup_ai_verdict TEXT,
  pickup_submitted_at INTEGER,
  lent_started_at INTEGER,
  due_at INTEGER,
  extensions_count INTEGER NOT NULL DEFAULT 0 CHECK (extensions_count >= 0 AND extensions_count <= 3),
  receiver_return_ticked_at INTEGER,
  return_photo_key TEXT,
  return_condition TEXT CHECK (return_condition IS NULL OR return_condition IN ('OK','MINOR_ISSUE','DAMAGED')),
  return_note TEXT,
  return_ai_status TEXT CHECK (return_ai_status IS NULL OR return_ai_status IN ('DONE','FAILED','SKIPPED')),
  return_ai_verdict TEXT,
  lender_confirmed_at INTEGER,
  returned_at INTEGER,
  was_late INTEGER,
  flag TEXT
);

-- Database-level guarantee: at most ONE open lending request per item even under races
CREATE UNIQUE INDEX IF NOT EXISTS uq_lend_one_open_request
  ON lend_requests(item_id)
  WHERE status IN ('LOCKED','PICKUP_SUBMITTED','LENT','RETURN_PENDING');

CREATE INDEX IF NOT EXISTS idx_lend_requests_item ON lend_requests(item_id);
CREATE INDEX IF NOT EXISTS idx_lend_requests_lender ON lend_requests(lender_id);
CREATE INDEX IF NOT EXISTS idx_lend_requests_receiver ON lend_requests(receiver_id);
CREATE INDEX IF NOT EXISTS idx_lend_requests_status_due ON lend_requests(status, due_at);
CREATE INDEX IF NOT EXISTS idx_lend_requests_status_deadline ON lend_requests(status, pickup_deadline);

CREATE TABLE IF NOT EXISTS lend_extensions (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES lend_requests(id),
  minutes INTEGER NOT NULL CHECK (minutes >= 1 AND minutes <= 4320),
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','DECLINED')),
  requested_at INTEGER NOT NULL,
  decided_at INTEGER
);

-- Database-level guarantee: at most ONE pending extension per request
CREATE UNIQUE INDEX IF NOT EXISTS uq_lend_one_pending_ext
  ON lend_extensions(request_id)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_lend_extensions_request ON lend_extensions(request_id);

CREATE TABLE IF NOT EXISTS lend_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES lend_requests(id),
  item_id TEXT NOT NULL REFERENCES items(id),
  user_id TEXT,
  event TEXT NOT NULL,
  details TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lend_events_request ON lend_events(request_id);
CREATE INDEX IF NOT EXISTS idx_lend_events_item ON lend_events(item_id);
CREATE INDEX IF NOT EXISTS idx_lend_events_user ON lend_events(user_id);

CREATE TABLE IF NOT EXISTS lend_alerts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL REFERENCES lend_requests(id),
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  UNIQUE(request_id, type, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_lend_alerts_user ON lend_alerts(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_lend_alerts_request ON lend_alerts(request_id);

CREATE TABLE IF NOT EXISTS lend_locations (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES lend_requests(id),
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy REAL,
  recorded_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lend_locations_request ON lend_locations(request_id, recorded_at DESC);
