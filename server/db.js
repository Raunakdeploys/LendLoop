import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const dbPath = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(process.cwd(), 'data', 'lendloop.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
export const db = new DatabaseSync(dbPath);

// Pragmas for durability, WAL concurrency, and strict foreign keys
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

// Unambiguous 6-char alphabet (no 0/O/1/I/L)
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function generateCode(length = 6) {
  let code = '';
  for (let i = 0; i < length; i += 1) {
    const idx = Math.floor(Math.random() * CODE_ALPHABET.length);
    code += CODE_ALPHABET[idx];
  }
  return code;
}

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      pin_salt TEXT NOT NULL,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('USER','ADMIN')),
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      location TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'AVAILABLE'
        CHECK (status IN ('AVAILABLE','BORROWED','MAINTENANCE')),
      maintenance_reason TEXT,
      owner_user_id TEXT REFERENCES users(id),
      owner_name TEXT,
      owner_email TEXT,
      owner_phone TEXT,
      pricing_mode TEXT NOT NULL DEFAULT 'FREE' CHECK (pricing_mode IN ('FREE','PAID')),
      price_amount INTEGER NOT NULL DEFAULT 0,
      price_duration_hours REAL,
      qr_data_url TEXT,
      hold_user_id TEXT,
      hold_user_name TEXT,
      hold_expires_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS borrow_records (
      id TEXT PRIMARY KEY,
      item_id TEXT NOT NULL REFERENCES items(id),
      borrower_id TEXT NOT NULL REFERENCES users(id),
      borrowed_at INTEGER NOT NULL,
      expected_return_at INTEGER NOT NULL,
      returned_at INTEGER,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETURNED')),
      out_photo_key TEXT,
      in_photo_key TEXT,
      return_condition TEXT CHECK (return_condition IN ('OK','MINOR_ISSUE','DAMAGED')),
      return_note TEXT,
      was_late INTEGER,
      ai_status TEXT CHECK (ai_status IN ('DONE','FAILED','SKIPPED')),
      ai_verdict TEXT,
      flag TEXT,
      caused_maintenance INTEGER NOT NULL DEFAULT 0,
      overdue_flagged_at INTEGER,
      estimated_fee INTEGER NOT NULL DEFAULT 0,
      handover_confirmed_at INTEGER,
      handover_confirmed_by TEXT,
      return_requested_at INTEGER,
      return_confirmed_at INTEGER,
      return_confirmed_by TEXT,
      return_rejected_reason TEXT
    );

    -- Database-level guarantee: at most ONE active loan per item, even under a race condition.
    CREATE UNIQUE INDEX IF NOT EXISTS uq_one_active_borrow
      ON borrow_records(item_id) WHERE status = 'ACTIVE';

    CREATE INDEX IF NOT EXISTS idx_records_borrower ON borrow_records(borrower_id);
    CREATE INDEX IF NOT EXISTS idx_records_status ON borrow_records(status, expected_return_at);

    CREATE TABLE IF NOT EXISTS activity_logs (
      id TEXT PRIMARY KEY,
      item_id TEXT,
      user_id TEXT,
      action TEXT NOT NULL,
      details TEXT,
      created_at INTEGER NOT NULL
    );

    -- PhotoStore SQLite BLOB storage (matches Gate G1 fallback design)
    CREATE TABLE IF NOT EXISTS photos (
      key TEXT PRIMARY KEY,
      content_type TEXT NOT NULL,
      data BLOB NOT NULL,
      created_at INTEGER NOT NULL
    );

    -- Server-side app config (stores claimed admin key hash when ADMIN_KEY env is unset)
    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  // Safe additive column migrations for existing databases
  const existingItemCols = new Set(
    db.prepare('PRAGMA table_info(items)').all().map((c) => c.name)
  );
  if (!existingItemCols.has('owner_user_id')) {
    db.exec('ALTER TABLE items ADD COLUMN owner_user_id TEXT;');
  }
  if (!existingItemCols.has('owner_name')) {
    db.exec('ALTER TABLE items ADD COLUMN owner_name TEXT;');
  }
  if (!existingItemCols.has('owner_email')) {
    db.exec('ALTER TABLE items ADD COLUMN owner_email TEXT;');
  }
  if (!existingItemCols.has('owner_phone')) {
    db.exec('ALTER TABLE items ADD COLUMN owner_phone TEXT;');
  }
  if (!existingItemCols.has('pricing_mode')) {
    db.exec("ALTER TABLE items ADD COLUMN pricing_mode TEXT NOT NULL DEFAULT 'FREE';");
  }
  if (!existingItemCols.has('price_amount')) {
    db.exec('ALTER TABLE items ADD COLUMN price_amount INTEGER NOT NULL DEFAULT 0;');
  }
  if (!existingItemCols.has('price_duration_hours')) {
    db.exec('ALTER TABLE items ADD COLUMN price_duration_hours REAL;');
  }
  if (!existingItemCols.has('qr_data_url')) {
    db.exec('ALTER TABLE items ADD COLUMN qr_data_url TEXT;');
  }
  if (!existingItemCols.has('hold_user_id')) {
    db.exec('ALTER TABLE items ADD COLUMN hold_user_id TEXT;');
  }
  if (!existingItemCols.has('hold_user_name')) {
    db.exec('ALTER TABLE items ADD COLUMN hold_user_name TEXT;');
  }
  if (!existingItemCols.has('hold_expires_at')) {
    db.exec('ALTER TABLE items ADD COLUMN hold_expires_at INTEGER;');
  }

  const existingCols = new Set(
    db.prepare('PRAGMA table_info(borrow_records)').all().map((c) => c.name)
  );
  if (!existingCols.has('out_photo_hash')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN out_photo_hash TEXT;');
  }
  if (!existingCols.has('in_photo_hash')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN in_photo_hash TEXT;');
  }
  if (!existingCols.has('receipt_hash')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN receipt_hash TEXT;');
  }
  if (!existingCols.has('estimated_fee')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN estimated_fee INTEGER NOT NULL DEFAULT 0;');
  }
  if (!existingCols.has('handover_confirmed_at')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN handover_confirmed_at INTEGER;');
  }
  if (!existingCols.has('handover_confirmed_by')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN handover_confirmed_by TEXT;');
  }
  if (!existingCols.has('return_requested_at')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN return_requested_at INTEGER;');
  }
  if (!existingCols.has('return_confirmed_at')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN return_confirmed_at INTEGER;');
  }
  if (!existingCols.has('return_confirmed_by')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN return_confirmed_by TEXT;');
  }
  if (!existingCols.has('return_rejected_reason')) {
    db.exec('ALTER TABLE borrow_records ADD COLUMN return_rejected_reason TEXT;');
  }

  // Seed ONLY real shared equipment items when the items table is empty.
  // Never seed fake borrowers or fake borrow transactions.
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM items').get();
  if (Number(countRow?.cnt || 0) === 0) {
    const now = Date.now();
    const realItems = [
      { id: 'CHR65W', name: '65W USB-C GaN Charger', category: 'Charger', location: 'Helpdesk Table A' },
      { id: 'PWB20K', name: '20,000mAh Power Bank', category: 'Power', location: 'Helpdesk Table A' },
      { id: 'HDM4KA', name: 'USB-C to HDMI 4K Adapter', category: 'Adapter', location: 'Helpdesk Table A' },
      { id: 'MSE01B', name: 'Wireless Silent Mouse', category: 'Peripheral', location: 'Helpdesk Table B' },
      { id: 'EXT6SK', name: '6-Socket Extension Board', category: 'Power', location: 'Helpdesk Table B' },
      { id: 'HUB7IN', name: '7-in-1 USB-C Hub', category: 'Adapter', location: 'Helpdesk Table A' },
      { id: 'CBL2MB', name: '2m Braided USB-C Cable', category: 'Cable', location: 'Helpdesk Table A' },
      { id: 'STDALU', name: 'Folding Aluminum Laptop Stand', category: 'Accessory', location: 'Helpdesk Table B' },
    ];

    const insertItem = db.prepare(`
      INSERT INTO items (id, name, category, location, status, maintenance_reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?)
    `);
    const insertLog = db.prepare(`
      INSERT INTO activity_logs (id, item_id, user_id, action, details, created_at)
      VALUES (?, ?, NULL, 'REGISTERED', ?, ?)
    `);

    for (const item of realItems) {
      insertItem.run(item.id, item.name, item.category, item.location, now, now);
      insertLog.run(`log_seed_${item.id}`, item.id, `${item.name} added to inventory`, now);
    }
  }
}

export function logActivity({ itemId = null, userId = null, action, details = null }) {
  const id = `log_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  db.prepare(`
    INSERT INTO activity_logs (id, item_id, user_id, action, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, itemId, userId, action, details, Date.now());
}

export function computeLoopScore(userId) {
  const row = db.prepare(`
    SELECT
      COUNT(*) AS returned_count,
      SUM(CASE WHEN was_late = 0 THEN 1 ELSE 0 END) AS on_time_count,
      SUM(CASE WHEN return_condition = 'OK' AND caused_maintenance = 0 THEN 1 ELSE 0 END) AS clean_count
    FROM borrow_records
    WHERE borrower_id = ? AND status = 'RETURNED'
  `).get(userId);

  const n = Number(row?.returned_count || 0);
  if (n === 0) {
    return { score: null, label: 'New', returnedCount: 0, onTimeRate: null, cleanRate: null };
  }

  const onTimeRate = Number(row.on_time_count || 0) / n;
  const cleanRate = Number(row.clean_count || 0) / n;
  const score = Math.round(70 * onTimeRate + 30 * cleanRate);

  return {
    score,
    label: String(score),
    returnedCount: n,
    onTimeRate: Math.round(onTimeRate * 100),
    cleanRate: Math.round(cleanRate * 100),
  };
}

export function firstName(fullName) {
  if (!fullName) return 'Borrower';
  return String(fullName).trim().split(/\s+/)[0] || 'Borrower';
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function computeReceiptHash({ recordId, itemId, outHash, inHash, condition, returnedAt }) {
  const payload = [
    recordId,
    itemId,
    outHash || 'no-out-photo',
    inHash || 'no-in-photo',
    condition || 'OK',
    String(returnedAt || 0),
  ].join('|');
  return sha256Hex(payload);
}

export function computeEstimatedFee({ pricingMode, priceAmount, priceDurationHours }, durationMs) {
  if (pricingMode !== 'PAID') return 0;
  const rate = Number(priceAmount || 0);
  const unitHours = Number(priceDurationHours || 0);
  if (rate <= 0 || unitHours <= 0 || durationMs <= 0) return 0;
  const durationHours = durationMs / (60 * 60 * 1000);
  return Math.max(1, Math.ceil(durationHours / unitHours)) * Math.round(rate);
}
