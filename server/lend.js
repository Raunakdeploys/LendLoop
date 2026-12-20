import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  db,
  generateCode,
  logActivity,
  computeLoopScore,
  firstName,
} from './db.js';
import { photoStore } from './photoStore.js';
import {
  getUserSession,
  getAdminSession,
  requireUser,
  requireAdmin,
} from './auth.js';
import { inspectReturn } from './ai.js';
import { broadcastEvent } from './events.js';

const PICKUP_WINDOW_MS = 30 * 60 * 1000;
const MAX_DURATION_MINUTES = 48 * 60;
const MAX_TOTAL_LENT_MINUTES = 72 * 60;
const MAX_EXTENSIONS = 3;
const MAX_OPEN_PER_RECEIVER = 3;
const LOCATION_SILENT_MS = 5 * 60 * 1000;
const LOCATION_MIN_INTERVAL_MS = 15 * 1000;
const LOCATION_KEEP_COUNT = 51; // latest point + last 50 points
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const OPEN_STATUSES = ['LOCKED', 'PICKUP_SUBMITTED', 'LENT', 'RETURN_PENDING'];
const OPEN_SQL_LIST = "'LOCKED','PICKUP_SUBMITTED','LENT','RETURN_PENDING'";
const WITHDRAWN_REASON = 'Withdrawn by owner';

export function normalizePhone(raw) {
  return String(raw || '').trim().replace(/[\s()-]/g, '');
}

const PHONE_REGEX = /^\+?\d{8,15}$/;

function newId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
}

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function formatClockHHMM(epochMs) {
  if (!epochMs) return '—';
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function parseJsonSafe(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

// ---------- Schema (mirrors migrations/0002_lending.sql) ----------

export function initLendSchema(database = db) {
  database.exec(`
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
  `);
}

// ---------- Helpers ----------

function addLendEvent({ requestId, itemId, userId = null, event, details = null, now = Date.now() }) {
  db.prepare(`
    INSERT INTO lend_events (id, request_id, item_id, user_id, event, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(newId('lev'), requestId, itemId, userId, event, details, now);
}

function addLendAlert({ userId, requestId, type, message, dedupeKey, now = Date.now() }) {
  const res = db.prepare(`
    INSERT OR IGNORE INTO lend_alerts (id, user_id, request_id, type, message, dedupe_key, created_at, read_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
  `).run(newId('lal'), userId, requestId, type, message, String(dedupeKey), now);
  return res.changes > 0;
}

function upsertContact(userId, phone, now = Date.now()) {
  db.prepare(`
    INSERT INTO lend_contacts (user_id, phone, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET phone = excluded.phone, updated_at = excluded.updated_at
  `).run(userId, phone, now);
}

function expireOneRequest(reqRow, now) {
  const res = db.prepare(`
    UPDATE lend_requests
    SET status = 'EXPIRED'
    WHERE id = ? AND status = 'LOCKED' AND pickup_deadline <= ?
  `).run(reqRow.id, now);
  if (res.changes === 0) return false;

  db.prepare(`
    UPDATE items SET status = 'AVAILABLE', updated_at = ?
    WHERE id = ? AND status = 'BORROWED'
  `).run(now, reqRow.item_id);

  addLendEvent({
    requestId: reqRow.id,
    itemId: reqRow.item_id,
    userId: null,
    event: 'EXPIRED',
    details: 'No pickup photo within 30 minutes — item released back to browse.',
    now,
  });
  addLendAlert({
    userId: reqRow.lender_id,
    requestId: reqRow.id,
    type: 'EXPIRED',
    message: `${reqRow.item_name || reqRow.item_id} lock expired (no pickup photo). Item is available again.`,
    dedupeKey: 'expired_lender',
    now,
  });
  addLendAlert({
    userId: reqRow.receiver_id,
    requestId: reqRow.id,
    type: 'EXPIRED',
    message: `Your 30-minute pickup window for ${reqRow.item_name || reqRow.item_id} expired.`,
    dedupeKey: 'expired_receiver',
    now,
  });
  return true;
}

// ---------- S2: Atomic, Idempotent Housekeeping ----------

export function lendHousekeeping(now = Date.now()) {
  let expiredCount = 0;
  let alertsCreated = 0;

  // (a) Expire LOCKED requests past pickup_deadline & release their items
  const staleLocks = db.prepare(`
    SELECT lr.id, lr.item_id, lr.lender_id, lr.receiver_id, lr.pickup_deadline, i.name AS item_name
    FROM lend_requests lr
    JOIN items i ON i.id = lr.item_id
    WHERE lr.status = 'LOCKED' AND lr.pickup_deadline <= ?
  `).all(now);

  for (const row of staleLocks) {
    if (expireOneRequest(row, now)) {
      expiredCount += 1;
    }
  }

  // (b1) Lender reminders at 5 and 15 min after pickup photo submitted (never auto-expire)
  const pendingConfirm = db.prepare(`
    SELECT lr.id, lr.item_id, lr.lender_id, lr.pickup_submitted_at, i.name AS item_name
    FROM lend_requests lr
    JOIN items i ON i.id = lr.item_id
    WHERE lr.status = 'PICKUP_SUBMITTED' AND lr.pickup_submitted_at IS NOT NULL
  `).all();

  for (const row of pendingConfirm) {
    const elapsedMs = now - Number(row.pickup_submitted_at);
    if (elapsedMs >= 5 * 60 * 1000) {
      if (addLendAlert({
        userId: row.lender_id,
        requestId: row.id,
        type: 'HANDOVER_REMINDER',
        message: `Pickup photo waiting 5+ min for ${row.item_name}. Confirm handover to start the timer.`,
        dedupeKey: '5m',
        now,
      })) alertsCreated += 1;
    }
    if (elapsedMs >= 15 * 60 * 1000) {
      if (addLendAlert({
        userId: row.lender_id,
        requestId: row.id,
        type: 'HANDOVER_REMINDER',
        message: `Pickup photo waiting 15+ min for ${row.item_name}. Please confirm handover or cancel.`,
        dedupeKey: '15m',
        now,
      })) alertsCreated += 1;
    }
  }

  // (b2) Due-soon (15m and 5m), overdue, and hourly reminders for LENT / RETURN_PENDING
  const activeLoans = db.prepare(`
    SELECT lr.id, lr.item_id, lr.lender_id, lr.receiver_id, lr.due_at, lr.lent_started_at, lr.status,
           i.name AS item_name, u.name AS receiver_name
    FROM lend_requests lr
    JOIN items i ON i.id = lr.item_id
    JOIN users u ON u.id = lr.receiver_id
    WHERE lr.status IN ('LENT','RETURN_PENDING') AND lr.due_at IS NOT NULL
  `).all();

  const latestLocStmt = db.prepare(`
    SELECT recorded_at FROM lend_locations WHERE request_id = ? ORDER BY recorded_at DESC LIMIT 1
  `);
  const hasOverdueEvtStmt = db.prepare(`
    SELECT 1 FROM lend_events WHERE request_id = ? AND event = 'OVERDUE' LIMIT 1
  `);

  for (const row of activeLoans) {
    const dueAt = Number(row.due_at);
    const remainMs = dueAt - now;

    if (remainMs > 0 && remainMs <= 15 * 60 * 1000) {
      if (addLendAlert({
        userId: row.receiver_id,
        requestId: row.id,
        type: 'DUE_SOON',
        message: `Return ${row.item_name} by ${formatClockHHMM(dueAt)}.`,
        dedupeKey: '15m',
        now,
      })) alertsCreated += 1;
    }
    if (remainMs > 0 && remainMs <= 5 * 60 * 1000) {
      if (addLendAlert({
        userId: row.receiver_id,
        requestId: row.id,
        type: 'DUE_SOON',
        message: `Urgent: return ${row.item_name} by ${formatClockHHMM(dueAt)} (under 5 min left).`,
        dedupeKey: '5m',
        now,
      })) alertsCreated += 1;
    }

    if (now > dueAt) {
      const hourBucket = Math.floor((now - dueAt) / (60 * 60 * 1000));
      const lenderMsg = hourBucket === 0
        ? `Not returned yet: ${row.item_name} (${firstName(row.receiver_name)}) was due at ${formatClockHHMM(dueAt)}.`
        : `Overdue reminder (${hourBucket}h+): ${row.item_name} (${firstName(row.receiver_name)}) is still not returned.`;

      if (addLendAlert({
        userId: row.lender_id,
        requestId: row.id,
        type: 'OVERDUE',
        message: lenderMsg,
        dedupeKey: `h${hourBucket}`,
        now,
      })) alertsCreated += 1;

      if (hourBucket === 0) {
        if (addLendAlert({
          userId: row.receiver_id,
          requestId: row.id,
          type: 'OVERDUE',
          message: `Overdue: please return ${row.item_name} immediately (was due ${formatClockHHMM(dueAt)}).`,
          dedupeKey: 'rx_h0',
          now,
        })) alertsCreated += 1;

        if (!hasOverdueEvtStmt.get(row.id)) {
          addLendEvent({
            requestId: row.id,
            itemId: row.item_id,
            userId: null,
            event: 'OVERDUE',
            details: `Due time ${formatClockHHMM(dueAt)} passed without confirmed return.`,
            now,
          });
        }
      }
    }

    // (c) Flag silent locations (> 5 min since last update or since loan started)
    const loc = latestLocStmt.get(row.id);
    const refTime = loc?.recorded_at ? Number(loc.recorded_at) : Number(row.lent_started_at || 0);
    if (refTime > 0 && now - refTime > LOCATION_SILENT_MS) {
      const bucket = Math.floor(refTime / 60000);
      if (addLendAlert({
        userId: row.lender_id,
        requestId: row.id,
        type: 'LOCATION_UNAVAILABLE',
        message: `Location unavailable since ${formatClockHHMM(refTime)} for ${row.item_name}.`,
        dedupeKey: `since_${bucket}`,
        now,
      })) alertsCreated += 1;
    }
  }

  if (expiredCount > 0) {
    broadcastEvent('wall:refresh', { reason: 'lend:expired', count: expiredCount });
    broadcastEvent('lend:update', { reason: 'expired' });
  }

  return { expiredCount, alertsCreated };
}

// ---------- Upload Middleware ----------

const lendUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      const err = new Error('Only JPEG, PNG, or WebP photos are allowed.');
      err.code = 'INVALID_FILE_TYPE';
      return cb(err, false);
    }
    return cb(null, true);
  },
});

function handlePhoto(fieldName, required = true) {
  return (req, res, next) => {
    lendUpload.single(fieldName)(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({ error: 'Photo must be 3MB or smaller.', code: 'PHOTO_TOO_LARGE' });
        }
        return res.status(400).json({ error: err.message || 'Invalid photo upload.', code: 'INVALID_PHOTO' });
      }
      if (required && !req.file) {
        return res.status(400).json({ error: 'A photo is required.', code: 'PHOTO_REQUIRED' });
      }
      return next();
    });
  };
}

// ---------- Validation Schemas ----------

const createItemSchema = z.object({
  name: z.string().trim().min(2).max(100),
  category: z.string().trim().min(2).max(40),
  pickupLocation: z.string().trim().min(2).max(120),
  phone: z.string().trim().transform(normalizePhone).refine((v) => PHONE_REGEX.test(v), {
    message: 'Enter a valid phone number (8–15 digits, optional leading +).',
  }),
  description: z.string().trim().max(500).optional(),
  pickupLat: z.union([z.coerce.number().finite().min(-90).max(90), z.literal(''), z.null(), z.undefined()])
    .transform((v) => (v === '' || v === null || v === undefined ? null : Number(v))),
  pickupLng: z.union([z.coerce.number().finite().min(-180).max(180), z.literal(''), z.null(), z.undefined()])
    .transform((v) => (v === '' || v === null || v === undefined ? null : Number(v))),
});

const createRequestSchema = z.object({
  itemId: z.string().trim().min(2).max(20),
  durationMinutes: z.coerce.number().int().min(1).max(MAX_DURATION_MINUTES),
  phone: z.string().trim().transform(normalizePhone).refine((v) => PHONE_REGEX.test(v), {
    message: 'Enter a valid phone number (8–15 digits, optional leading +).',
  }),
  locationConsent: z.boolean().refine((v) => v === true, {
    message: 'You must consent to live location sharing while the item is lent.',
  }),
});

const pickupMetaSchema = z.object({
  condition: z.enum(['OK', 'MINOR_ISSUE', 'DAMAGED']),
});

const extensionSchema = z.object({
  minutes: z.coerce.number().int().min(5).max(MAX_TOTAL_LENT_MINUTES),
  reason: z.string().trim().max(240).optional(),
});

const locationSchema = z.object({
  lat: z.coerce.number().finite().min(-90).max(90),
  lng: z.coerce.number().finite().min(-180).max(180),
  accuracy: z.coerce.number().finite().min(0).max(100000).optional().nullable(),
});

const returnPhotoMetaSchema = z.object({
  condition: z.enum(['OK', 'MINOR_ISSUE', 'DAMAGED']),
  note: z.string().trim().max(500).optional(),
});

// ---------- Serialization ----------

function formatRequestRow(r, viewerRole) {
  const extensions = db.prepare(`
    SELECT id, request_id, minutes, reason, status, requested_at, decided_at
    FROM lend_extensions
    WHERE request_id = ?
    ORDER BY requested_at DESC
  `).all(r.id);

  const pendingExtension = extensions.find((e) => e.status === 'PENDING') || null;
  const itemPhotoExists = Boolean(db.prepare('SELECT 1 FROM photos WHERE key = ?').get(`lend/item/${r.item_id}/photo`));

  const base = {
    id: r.id,
    itemId: r.item_id,
    itemName: r.item_name,
    itemCategory: r.item_category,
    itemStatus: r.item_status,
    pickupLocation: r.pickup_location,
    pickupLat: r.pickup_lat !== null && r.pickup_lat !== undefined ? Number(r.pickup_lat) : null,
    pickupLng: r.pickup_lng !== null && r.pickup_lng !== undefined ? Number(r.pickup_lng) : null,
    itemPhotoUrl: itemPhotoExists ? `/api/lend/items/${r.item_id}/photo` : null,
    status: r.status,
    durationMinutes: Number(r.duration_minutes),
    lockedAt: Number(r.locked_at),
    pickupDeadline: Number(r.pickup_deadline),
    hasPickupPhoto: Boolean(r.pickup_photo_key),
    pickupPhotoUrl: r.pickup_photo_key ? `/api/lend/photos/${r.id}/pickup` : null,
    pickupCondition: r.pickup_condition || null,
    pickupAiStatus: r.pickup_ai_status || null,
    pickupAiVerdict: parseJsonSafe(r.pickup_ai_verdict),
    pickupSubmittedAt: r.pickup_submitted_at ? Number(r.pickup_submitted_at) : null,
    lentStartedAt: r.lent_started_at ? Number(r.lent_started_at) : null,
    dueAt: r.due_at ? Number(r.due_at) : null,
    extensionsCount: Number(r.extensions_count || 0),
    extensions: extensions.map((e) => ({
      id: e.id,
      minutes: Number(e.minutes),
      reason: e.reason || null,
      status: e.status,
      requestedAt: Number(e.requested_at),
      decidedAt: e.decided_at ? Number(e.decided_at) : null,
    })),
    pendingExtension: pendingExtension
      ? {
          id: pendingExtension.id,
          minutes: Number(pendingExtension.minutes),
          reason: pendingExtension.reason || null,
          status: pendingExtension.status,
          requestedAt: Number(pendingExtension.requested_at),
        }
      : null,
    receiverReturnTickedAt: r.receiver_return_ticked_at ? Number(r.receiver_return_ticked_at) : null,
    hasReturnPhoto: Boolean(r.return_photo_key),
    returnPhotoUrl: r.return_photo_key ? `/api/lend/photos/${r.id}/return` : null,
    returnCondition: r.return_condition || null,
    returnNote: r.return_note || null,
    returnAiStatus: r.return_ai_status || null,
    returnAiVerdict: parseJsonSafe(r.return_ai_verdict),
    lenderConfirmedAt: r.lender_confirmed_at ? Number(r.lender_confirmed_at) : null,
    returnedAt: r.returned_at ? Number(r.returned_at) : null,
    wasLate: r.was_late === 1 ? true : r.was_late === 0 ? false : null,
    flag: r.flag || null,
    viewerRole,
    lenderName: r.lender_name,
    lenderPhone: r.lender_phone,
    receiverName: r.receiver_name,
    receiverPhone: r.receiver_phone,
  };

  return base;
}

function getRequestWithJoins(requestId) {
  return db.prepare(`
    SELECT
      lr.*,
      i.name AS item_name,
      i.category AS item_category,
      i.status AS item_status,
      io.pickup_location,
      io.pickup_lat,
      io.pickup_lng,
      io.owner_phone AS lender_phone,
      lu.name AS lender_name,
      ru.name AS receiver_name
    FROM lend_requests lr
    JOIN items i ON i.id = lr.item_id
    JOIN item_owners io ON io.item_id = lr.item_id
    JOIN users lu ON lu.id = lr.lender_id
    JOIN users ru ON ru.id = lr.receiver_id
    WHERE lr.id = ?
  `).get(requestId);
}

// ---------- Express Router ----------

export function createLendRouter() {
  initLendSchema(db);
  const router = express.Router();

  // Lightweight background sweep so overdue/expiry alerts stay fresh even between polls
  const sweep = setInterval(() => {
    try {
      lendHousekeeping(Date.now());
    } catch (err) {
      console.error('[LENDLOOP LEND] Sweep error:', err?.message || err);
    }
  }, 60 * 1000);
  sweep.unref?.();

  // Run idempotent housekeeping at the start of every /api/lend endpoint
  router.use((_req, _res, next) => {
    try {
      lendHousekeeping(Date.now());
    } catch (err) {
      console.error('[LENDLOOP LEND] Housekeeping error:', err?.message || err);
    }
    next();
  });

  // ---- Items ----

  router.post('/items', requireUser, handlePhoto('photo', false), (req, res) => {
    const parsed = createItemSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues?.[0]?.message || 'Check all required item fields.',
        code: 'VALIDATION_ERROR',
      });
    }

    const { name, category, pickupLocation, phone, description, pickupLat, pickupLng } = parsed.data;
    const now = Date.now();

    let code = generateCode(6);
    for (let i = 0; i < 6; i += 1) {
      if (!db.prepare('SELECT 1 FROM items WHERE id = ?').get(code)) break;
      code = generateCode(6);
    }

    db.prepare(`
      INSERT INTO items (
        id, name, category, location, status, maintenance_reason,
        owner_user_id, owner_name, owner_email, owner_phone,
        pricing_mode, price_amount, price_duration_hours, qr_data_url,
        created_at, updated_at
      )
      VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?, NULL, ?, 'FREE', 0, NULL, NULL, ?, ?)
    `).run(code, name, category, pickupLocation, req.user.id, req.user.name, phone, now, now);

    db.prepare(`
      INSERT INTO item_owners (item_id, owner_id, owner_phone, pickup_location, pickup_lat, pickup_lng, description, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(code, req.user.id, phone, pickupLocation, pickupLat, pickupLng, description || null, now);

    upsertContact(req.user.id, phone, now);

    let hasPhoto = false;
    if (req.file) {
      photoStore.put(`lend/item/${code}/photo`, req.file.buffer, req.file.mimetype);
      hasPhoto = true;
    }

    logActivity({
      itemId: code,
      userId: req.user.id,
      action: 'REGISTERED',
      details: `${firstName(req.user.name)} listed ${name} for peer lending`,
    });
    broadcastEvent('wall:refresh', { reason: 'lend:item:add', itemId: code });

    return res.status(201).json({
      item: {
        id: code,
        name,
        category,
        pickupLocation,
        pickupLat,
        pickupLng,
        description: description || null,
        ownerPhone: phone,
        status: 'AVAILABLE',
        hasPhoto,
        photoUrl: hasPhoto ? `/api/lend/items/${code}/photo` : null,
        createdAt: now,
      },
    });
  });

  router.get('/items/:id/photo', (req, res) => {
    const code = normalizeCode(req.params.id);
    if (!code) return res.status(400).json({ error: 'Invalid item ID.', code: 'INVALID_CODE' });
    const stored = photoStore.get(`lend/item/${code}/photo`);
    if (!stored) return res.status(404).json({ error: 'No listing photo.', code: 'PHOTO_NOT_FOUND' });
    res.setHeader('Content-Type', stored.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.send(stored.data);
  });

  router.post('/items/:id/withdraw', requireUser, (req, res) => {
    const code = normalizeCode(req.params.id);
    const owner = db.prepare('SELECT * FROM item_owners WHERE item_id = ?').get(code);
    if (!owner) return res.status(404).json({ error: 'Peer-lent item not found.', code: 'ITEM_NOT_FOUND' });
    if (owner.owner_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the item owner can withdraw it.', code: 'FORBIDDEN' });
    }

    const openReq = db.prepare(`
      SELECT id FROM lend_requests WHERE item_id = ? AND status IN (${OPEN_SQL_LIST}) LIMIT 1
    `).get(code);
    if (openReq) {
      return res.status(409).json({
        error: 'Cannot withdraw while a borrow request or loan is open.',
        code: 'OPEN_LOAN_EXISTS',
      });
    }

    const now = Date.now();
    const upd = db.prepare(`
      UPDATE items
      SET status = 'MAINTENANCE', maintenance_reason = ?, updated_at = ?
      WHERE id = ? AND status = 'AVAILABLE'
    `).run(WITHDRAWN_REASON, now, code);

    if (upd.changes === 0) {
      return res.status(409).json({
        error: 'Item cannot be withdrawn right now (not available).',
        code: 'ITEM_NOT_AVAILABLE',
      });
    }

    broadcastEvent('wall:refresh', { reason: 'lend:item:withdraw', itemId: code });
    return res.json({ ok: true, itemId: code, status: 'MAINTENANCE', maintenanceReason: WITHDRAWN_REASON });
  });

  router.post('/items/:id/relist', requireUser, (req, res) => {
    const code = normalizeCode(req.params.id);
    const owner = db.prepare('SELECT * FROM item_owners WHERE item_id = ?').get(code);
    if (!owner) return res.status(404).json({ error: 'Peer-lent item not found.', code: 'ITEM_NOT_FOUND' });
    if (owner.owner_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the item owner can re-list it.', code: 'FORBIDDEN' });
    }

    const now = Date.now();
    const upd = db.prepare(`
      UPDATE items
      SET status = 'AVAILABLE', maintenance_reason = NULL, updated_at = ?
      WHERE id = ? AND status = 'MAINTENANCE' AND maintenance_reason = ?
    `).run(now, code, WITHDRAWN_REASON);

    if (upd.changes === 0) {
      return res.status(409).json({
        error: 'Only items withdrawn by the owner can be re-listed.',
        code: 'CANNOT_RELIST',
      });
    }

    broadcastEvent('wall:refresh', { reason: 'lend:item:relist', itemId: code });
    return res.json({ ok: true, itemId: code, status: 'AVAILABLE' });
  });

  router.get('/browse', (req, res) => {
    const now = Date.now();
    const session = getUserSession(req);
    const viewerId = session?.user?.id || null;
    const search = String(req.query.q || '').trim().toLowerCase();
    const category = String(req.query.category || '').trim().toLowerCase();

    // ZERO PII returned here: no names, no phone numbers, no exact coordinates
    const rows = db.prepare(`
      SELECT
        i.id, i.name, i.category, i.status, i.maintenance_reason,
        io.owner_id, io.pickup_location, io.description,
        lr.status AS open_status, lr.due_at, lr.pickup_deadline
      FROM item_owners io
      JOIN items i ON i.id = io.item_id
      LEFT JOIN lend_requests lr
        ON lr.item_id = i.id AND lr.status IN (${OPEN_SQL_LIST})
      ORDER BY i.created_at DESC
    `).all();

    const items = [];
    for (const r of rows) {
      if (viewerId && r.owner_id === viewerId) continue;
      if (r.status === 'MAINTENANCE') continue; // Withdrawn or damage-held items are hidden from browse
      if (search && !`${r.name} ${r.category} ${r.pickup_location} ${r.description || ''}`.toLowerCase().includes(search)) {
        continue;
      }
      if (category && category !== 'all' && r.category.toLowerCase() !== category) {
        continue;
      }
      const inProgress = r.status === 'BORROWED' || Boolean(r.open_status);
      const backAroundAt = inProgress ? Number(r.due_at || r.pickup_deadline || 0) || null : null;
      const hasPhoto = Boolean(db.prepare('SELECT 1 FROM photos WHERE key = ?').get(`lend/item/${r.id}/photo`));

      items.push({
        id: r.id,
        name: r.name,
        category: r.category,
        pickupLocation: r.pickup_location,
        description: r.description || null,
        hasPhoto,
        photoUrl: hasPhoto ? `/api/lend/items/${r.id}/photo` : null,
        state: inProgress ? 'IN_PROGRESS' : 'AVAILABLE',
        backAroundAt,
        backAroundLabel: backAroundAt ? formatClockHHMM(backAroundAt) : null,
      });
    }

    res.json({ serverTime: now, items });
  });

  // ---- Lock (instant, no approval) ----

  router.post('/requests', requireUser, (req, res) => {
    const parsed = createRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues?.[0]?.message || 'Invalid borrow request.',
        code: 'VALIDATION_ERROR',
      });
    }

    const { durationMinutes, phone } = parsed.data;
    const itemId = normalizeCode(parsed.data.itemId);
    const now = Date.now();

    const ownerRow = db.prepare(`
      SELECT io.*, i.name AS item_name, i.status AS item_status, i.maintenance_reason, u.name AS lender_name
      FROM item_owners io
      JOIN items i ON i.id = io.item_id
      JOIN users u ON u.id = io.owner_id
      WHERE io.item_id = ?
    `).get(itemId);

    if (!ownerRow) {
      return res.status(404).json({ error: 'Peer-lent item not found.', code: 'ITEM_NOT_FOUND' });
    }
    if (ownerRow.owner_id === req.user.id) {
      return res.status(403).json({ error: 'You cannot borrow your own listed item.', code: 'OWN_ITEM' });
    }
    if (ownerRow.item_status === 'MAINTENANCE' && ownerRow.maintenance_reason === WITHDRAWN_REASON) {
      return res.status(409).json({ error: 'This item has been withdrawn by its owner.', code: 'ITEM_WITHDRAWN' });
    }

    const openCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM lend_requests WHERE receiver_id = ? AND status IN (${OPEN_SQL_LIST})`)
        .get(req.user.id)?.c || 0
    );
    if (openCount >= MAX_OPEN_PER_RECEIVER) {
      return res.status(409).json({
        error: `You can have at most ${MAX_OPEN_PER_RECEIVER} open peer loans at a time.`,
        code: 'MAX_OPEN_REQUESTS',
      });
    }

    // Atomic claim on items table
    const claim = db.prepare(`
      UPDATE items SET status = 'BORROWED', updated_at = ?
      WHERE id = ? AND status = 'AVAILABLE'
    `).run(now, itemId);

    if (claim.changes === 0) {
      return res.status(409).json({
        error: 'This item is currently in progress or unavailable.',
        code: 'ITEM_NOT_AVAILABLE',
      });
    }

    const requestId = newId('lreq');
    const pickupDeadline = now + PICKUP_WINDOW_MS;

    try {
      db.prepare(`
        INSERT INTO lend_requests (
          id, item_id, lender_id, receiver_id, status, receiver_phone,
          duration_minutes, locked_at, pickup_deadline, extensions_count
        )
        VALUES (?, ?, ?, ?, 'LOCKED', ?, ?, ?, ?, 0)
      `).run(requestId, itemId, ownerRow.owner_id, req.user.id, phone, durationMinutes, now, pickupDeadline);
    } catch (err) {
      // Compensating release if insert fails (e.g., partial unique index race)
      db.prepare(`UPDATE items SET status = 'AVAILABLE', updated_at = ? WHERE id = ? AND status = 'BORROWED'`)
        .run(Date.now(), itemId);
      if (String(err?.message || '').toUpperCase().includes('UNIQUE')) {
        return res.status(409).json({
          error: 'Someone else just locked this item at the same instant.',
          code: 'ITEM_NOT_AVAILABLE',
        });
      }
      console.error('[LENDLOOP LEND] Insert request failed:', err);
      return res.status(500).json({ error: 'Could not lock item. Please retry.', code: 'DB_ERROR' });
    }

    upsertContact(req.user.id, phone, now);

    addLendEvent({
      requestId,
      itemId,
      userId: req.user.id,
      event: 'LOCKED',
      details: `${firstName(req.user.name)} locked item for ${durationMinutes}m. Pickup before ${formatClockHHMM(pickupDeadline)}.`,
      now,
    });
    addLendAlert({
      userId: ownerRow.owner_id,
      requestId,
      type: 'NEW_LOCK',
      message: `${req.user.name} (${phone}) locked ${ownerRow.item_name} for ${durationMinutes} min. Pickup by ${formatClockHHMM(pickupDeadline)}.`,
      dedupeKey: 'locked',
      now,
    });

    broadcastEvent('wall:refresh', { reason: 'lend:lock', itemId });
    broadcastEvent('lend:update', { reason: 'lock', requestId, itemId });

    const row = getRequestWithJoins(requestId);
    const events = db.prepare('SELECT * FROM lend_events WHERE request_id = ? ORDER BY created_at ASC').all(requestId);
    return res.status(201).json({
      serverTime: now,
      request: formatRequestRow(row, 'receiver'),
      lenderName: ownerRow.lender_name,
      lenderPhone: ownerRow.owner_phone,
      pickupLocation: ownerRow.pickup_location,
      pickupLat: ownerRow.pickup_lat !== null ? Number(ownerRow.pickup_lat) : null,
      pickupLng: ownerRow.pickup_lng !== null ? Number(ownerRow.pickup_lng) : null,
      pickupDeadline,
      timeline: events,
    });
  });

  // ---- Handover ----

  router.post('/requests/:id/pickup', requireUser, handlePhoto('photo', true), async (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = getRequestWithJoins(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (existing.receiver_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the borrower can submit the pickup photo.', code: 'FORBIDDEN' });
    }

    const now = Date.now();
    if (existing.status === 'EXPIRED' || (existing.status === 'LOCKED' && now > Number(existing.pickup_deadline))) {
      expireOneRequest(existing, now);
      return res.status(409).json({
        error: 'The 30-minute pickup window expired. This item has been released.',
        code: 'PICKUP_WINDOW_EXPIRED',
      });
    }
    if (existing.status !== 'LOCKED') {
      return res.status(409).json({
        error: `Cannot submit pickup photo in status ${existing.status}.`,
        code: 'INVALID_STATUS',
      });
    }

    const parsed = pickupMetaSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Choose condition: OK, Minor issue, or Damaged.', code: 'VALIDATION_ERROR' });
    }

    const photoKey = `lend/pickup/${requestId}/photo`;
    photoStore.put(photoKey, req.file.buffer, req.file.mimetype);

    // Advisory-only AI check (8s timeout, fail-open, never blocks)
    const aiResult = await inspectReturn({
      itemName: existing.item_name,
      photoBuffer: req.file.buffer,
      photoMimeType: req.file.mimetype,
      note: null,
    });

    const submittedAt = Date.now();
    const upd = db.prepare(`
      UPDATE lend_requests
      SET status = 'PICKUP_SUBMITTED',
          pickup_photo_key = ?,
          pickup_condition = ?,
          pickup_ai_status = ?,
          pickup_ai_verdict = ?,
          pickup_submitted_at = ?
      WHERE id = ? AND status = 'LOCKED' AND receiver_id = ? AND pickup_deadline >= ?
    `).run(
      photoKey,
      parsed.data.condition,
      aiResult.aiStatus,
      aiResult.verdict ? JSON.stringify(aiResult.verdict) : null,
      submittedAt,
      requestId,
      req.user.id,
      submittedAt
    );

    if (upd.changes === 0) {
      photoStore.delete(photoKey);
      const latest = getRequestWithJoins(requestId);
      if (latest && (latest.status === 'EXPIRED' || (latest.status === 'LOCKED' && submittedAt > Number(latest.pickup_deadline)))) {
        expireOneRequest(latest, submittedAt);
        return res.status(409).json({ error: 'Pickup window expired.', code: 'PICKUP_WINDOW_EXPIRED' });
      }
      return res.status(409).json({ error: 'Request state changed concurrently.', code: 'INVALID_STATUS' });
    }

    addLendEvent({
      requestId,
      itemId: existing.item_id,
      userId: req.user.id,
      event: 'PICKUP_SUBMITTED',
      details: `Pickup photo submitted (${parsed.data.condition}). Waiting for lender confirmation.`,
      now: submittedAt,
    });
    addLendAlert({
      userId: existing.lender_id,
      requestId,
      type: 'PICKUP_SUBMITTED',
      message: `${firstName(req.user.name)} uploaded a pickup photo for ${existing.item_name}. Confirm handover to start the timer.`,
      dedupeKey: 'photo',
      now: submittedAt,
    });

    broadcastEvent('lend:update', { reason: 'pickup_submitted', requestId, itemId: existing.item_id });
    return res.json({
      serverTime: submittedAt,
      request: formatRequestRow(getRequestWithJoins(requestId), 'receiver'),
    });
  });

  router.post('/requests/:id/confirm-handover', requireUser, (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = getRequestWithJoins(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (existing.lender_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the lender can confirm handover.', code: 'FORBIDDEN' });
    }
    if (existing.status === 'LOCKED') {
      return res.status(409).json({
        error: 'Waiting for the receiver to upload a pickup photo first.',
        code: 'PHOTO_REQUIRED_FIRST',
      });
    }
    if (existing.status !== 'PICKUP_SUBMITTED') {
      return res.status(409).json({
        error: `Cannot confirm handover in status ${existing.status}.`,
        code: 'INVALID_STATUS',
      });
    }

    const now = Date.now();
    const dueAt = now + Number(existing.duration_minutes) * 60 * 1000;

    const upd = db.prepare(`
      UPDATE lend_requests
      SET status = 'LENT', lent_started_at = ?, due_at = ?
      WHERE id = ? AND status = 'PICKUP_SUBMITTED' AND lender_id = ?
    `).run(now, dueAt, requestId, req.user.id);

    if (upd.changes === 0) {
      return res.status(409).json({ error: 'Handover was already confirmed or cancelled.', code: 'INVALID_STATUS' });
    }

    addLendEvent({
      requestId,
      itemId: existing.item_id,
      userId: req.user.id,
      event: 'HANDOVER_CONFIRMED',
      details: `Lender confirmed handover. Timer started — due at ${formatClockHHMM(dueAt)}.`,
      now,
    });
    addLendAlert({
      userId: existing.receiver_id,
      requestId,
      type: 'HANDOVER_CONFIRMED',
      message: `Handover confirmed for ${existing.item_name}. Timer started — return by ${formatClockHHMM(dueAt)}.`,
      dedupeKey: 'confirmed',
      now,
    });

    broadcastEvent('wall:refresh', { reason: 'lend:handover', itemId: existing.item_id });
    broadcastEvent('lend:update', { reason: 'handover_confirmed', requestId, itemId: existing.item_id });
    return res.json({
      serverTime: now,
      request: formatRequestRow(getRequestWithJoins(requestId), 'lender'),
    });
  });

  router.post('/requests/:id/cancel', requireUser, (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = getRequestWithJoins(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    const isLender = existing.lender_id === req.user.id;
    const isReceiver = existing.receiver_id === req.user.id;
    if (!isLender && !isReceiver) {
      return res.status(403).json({ error: 'Only the lender or receiver can cancel this request.', code: 'FORBIDDEN' });
    }

    const now = Date.now();
    const upd = db.prepare(`
      UPDATE lend_requests
      SET status = 'CANCELLED'
      WHERE id = ? AND status IN ('LOCKED','PICKUP_SUBMITTED')
    `).run(requestId);

    if (upd.changes === 0) {
      return res.status(409).json({
        error: 'Cannot cancel after handover has been confirmed.',
        code: 'CANNOT_CANCEL',
      });
    }

    db.prepare(`
      UPDATE items SET status = 'AVAILABLE', updated_at = ?
      WHERE id = ? AND status = 'BORROWED'
    `).run(now, existing.item_id);

    const who = isLender ? 'Lender' : 'Receiver';
    const otherUserId = isLender ? existing.receiver_id : existing.lender_id;

    addLendEvent({
      requestId,
      itemId: existing.item_id,
      userId: req.user.id,
      event: 'CANCELLED',
      details: `${who} cancelled before handover confirmation. Item released.`,
      now,
    });
    addLendAlert({
      userId: otherUserId,
      requestId,
      type: 'CANCELLED',
      message: `${who} cancelled the request for ${existing.item_name}.`,
      dedupeKey: 'cancelled',
      now,
    });

    broadcastEvent('wall:refresh', { reason: 'lend:cancel', itemId: existing.item_id });
    broadcastEvent('lend:update', { reason: 'cancelled', requestId, itemId: existing.item_id });
    return res.json({
      serverTime: now,
      request: formatRequestRow(getRequestWithJoins(requestId), isLender ? 'lender' : 'receiver'),
    });
  });

  // ---- Extensions ----

  router.post('/requests/:id/extensions', requireUser, (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = getRequestWithJoins(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (existing.receiver_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the borrower can request an extension.', code: 'FORBIDDEN' });
    }
    if (existing.status !== 'LENT') {
      return res.status(409).json({ error: 'Extensions can only be requested while lent.', code: 'INVALID_STATUS' });
    }

    const parsed = extensionSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Enter extension minutes between 5 and 4320.', code: 'VALIDATION_ERROR' });
    }

    if (Number(existing.extensions_count || 0) >= MAX_EXTENSIONS) {
      return res.status(409).json({ error: 'Maximum of 3 extensions reached.', code: 'MAX_EXTENSIONS' });
    }

    const currentTotalMin = (Number(existing.due_at) - Number(existing.lent_started_at)) / 60000;
    if (currentTotalMin + parsed.data.minutes > MAX_TOTAL_LENT_MINUTES) {
      return res.status(409).json({
        error: 'Total lent time cannot exceed 72 hours.',
        code: 'MAX_DURATION_EXCEEDED',
      });
    }

    const pending = db.prepare(`
      SELECT id FROM lend_extensions WHERE request_id = ? AND status = 'PENDING' LIMIT 1
    `).get(requestId);
    if (pending) {
      return res.status(409).json({
        error: 'An extension request is already pending approval.',
        code: 'EXTENSION_PENDING',
      });
    }

    const now = Date.now();
    const extId = newId('lext');
    try {
      db.prepare(`
        INSERT INTO lend_extensions (id, request_id, minutes, reason, status, requested_at, decided_at)
        VALUES (?, ?, ?, ?, 'PENDING', ?, NULL)
      `).run(extId, requestId, parsed.data.minutes, parsed.data.reason || null, now);
    } catch (err) {
      if (String(err?.message || '').toUpperCase().includes('UNIQUE')) {
        return res.status(409).json({
          error: 'An extension request is already pending approval.',
          code: 'EXTENSION_PENDING',
        });
      }
      throw err;
    }

    addLendEvent({
      requestId,
      itemId: existing.item_id,
      userId: req.user.id,
      event: 'EXTENSION_REQUESTED',
      details: `Requested +${parsed.data.minutes}m${parsed.data.reason ? ` — ${parsed.data.reason}` : ''}`,
      now,
    });
    addLendAlert({
      userId: existing.lender_id,
      requestId,
      type: 'EXTENSION_REQUESTED',
      message: `${firstName(req.user.name)} asked for +${parsed.data.minutes}m more on ${existing.item_name}.`,
      dedupeKey: extId,
      now,
    });

    broadcastEvent('lend:update', { reason: 'extension_requested', requestId });
    return res.status(201).json({
      serverTime: now,
      extension: {
        id: extId,
        requestId,
        minutes: parsed.data.minutes,
        reason: parsed.data.reason || null,
        status: 'PENDING',
        requestedAt: now,
        decidedAt: null,
      },
    });
  });

  router.post('/extensions/:id/approve', requireUser, (req, res) => {
    const extId = String(req.params.id || '').trim();
    const ext = db.prepare('SELECT * FROM lend_extensions WHERE id = ?').get(extId);
    if (!ext) return res.status(404).json({ error: 'Extension request not found.', code: 'EXTENSION_NOT_FOUND' });

    const reqRow = getRequestWithJoins(ext.request_id);
    if (!reqRow) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (reqRow.lender_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the lender can approve extensions.', code: 'FORBIDDEN' });
    }
    if (ext.status !== 'PENDING') {
      return res.status(409).json({ error: `Extension already ${ext.status.toLowerCase()}.`, code: 'EXTENSION_ALREADY_DECIDED' });
    }
    if (reqRow.status !== 'LENT') {
      return res.status(409).json({ error: 'Cannot approve extension once loan is not active.', code: 'INVALID_STATUS' });
    }

    const now = Date.now();
    const addMs = Number(ext.minutes) * 60 * 1000;
    const maxTotalMs = MAX_TOTAL_LENT_MINUTES * 60 * 1000;

    // Atomic conditional update on extension first
    const extUpd = db.prepare(`
      UPDATE lend_extensions SET status = 'APPROVED', decided_at = ?
      WHERE id = ? AND status = 'PENDING'
    `).run(now, extId);
    if (extUpd.changes === 0) {
      return res.status(409).json({ error: 'Extension was already decided.', code: 'EXTENSION_ALREADY_DECIDED' });
    }

    // Atomic conditional update on parent loan (enforces LENT, max 3, max 72h)
    const reqUpd = db.prepare(`
      UPDATE lend_requests
      SET due_at = due_at + ?, extensions_count = extensions_count + 1
      WHERE id = ?
        AND status = 'LENT'
        AND extensions_count < ?
        AND ((due_at + ? - lent_started_at) <= ?)
    `).run(addMs, reqRow.id, MAX_EXTENSIONS, addMs, maxTotalMs);

    if (reqUpd.changes === 0) {
      db.prepare(`UPDATE lend_extensions SET status = 'DECLINED', decided_at = ? WHERE id = ?`).run(now, extId);
      return res.status(409).json({
        error: 'Extension cannot be approved (limit reached or loan status changed).',
        code: 'MAX_DURATION_EXCEEDED',
      });
    }

    const updated = getRequestWithJoins(reqRow.id);
    addLendEvent({
      requestId: reqRow.id,
      itemId: reqRow.item_id,
      userId: req.user.id,
      event: 'EXTENSION_APPROVED',
      details: `Approved +${ext.minutes}m. New due time: ${formatClockHHMM(Number(updated.due_at))}.`,
      now,
    });
    addLendAlert({
      userId: reqRow.receiver_id,
      requestId: reqRow.id,
      type: 'EXTENSION_APPROVED',
      message: `Extension approved (+${ext.minutes}m) for ${reqRow.item_name}. New due time: ${formatClockHHMM(Number(updated.due_at))}.`,
      dedupeKey: extId,
      now,
    });

    broadcastEvent('wall:refresh', { reason: 'lend:extension_approved', itemId: reqRow.item_id });
    broadcastEvent('lend:update', { reason: 'extension_approved', requestId: reqRow.id });
    return res.json({
      serverTime: now,
      extension: { id: extId, status: 'APPROVED', decidedAt: now, minutes: Number(ext.minutes) },
      request: formatRequestRow(updated, 'lender'),
    });
  });

  router.post('/extensions/:id/decline', requireUser, (req, res) => {
    const extId = String(req.params.id || '').trim();
    const ext = db.prepare('SELECT * FROM lend_extensions WHERE id = ?').get(extId);
    if (!ext) return res.status(404).json({ error: 'Extension request not found.', code: 'EXTENSION_NOT_FOUND' });

    const reqRow = getRequestWithJoins(ext.request_id);
    if (!reqRow) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (reqRow.lender_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the lender can decline extensions.', code: 'FORBIDDEN' });
    }

    const now = Date.now();
    const extUpd = db.prepare(`
      UPDATE lend_extensions SET status = 'DECLINED', decided_at = ?
      WHERE id = ? AND status = 'PENDING'
    `).run(now, extId);
    if (extUpd.changes === 0) {
      return res.status(409).json({ error: 'Extension was already decided.', code: 'EXTENSION_ALREADY_DECIDED' });
    }

    addLendEvent({
      requestId: reqRow.id,
      itemId: reqRow.item_id,
      userId: req.user.id,
      event: 'EXTENSION_DECLINED',
      details: `Declined +${ext.minutes}m request. Due time remains ${formatClockHHMM(Number(reqRow.due_at))}.`,
      now,
    });
    addLendAlert({
      userId: reqRow.receiver_id,
      requestId: reqRow.id,
      type: 'EXTENSION_DECLINED',
      message: `Extension declined (+${ext.minutes}m) for ${reqRow.item_name}. Still due at ${formatClockHHMM(Number(reqRow.due_at))}.`,
      dedupeKey: extId,
      now,
    });

    broadcastEvent('lend:update', { reason: 'extension_declined', requestId: reqRow.id });
    return res.json({
      serverTime: now,
      extension: { id: extId, status: 'DECLINED', decidedAt: now, minutes: Number(ext.minutes) },
      request: formatRequestRow(getRequestWithJoins(reqRow.id), 'lender'),
    });
  });

  // ---- Live Location ----

  router.post('/requests/:id/location', requireUser, (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = db.prepare('SELECT id, receiver_id, status FROM lend_requests WHERE id = ?').get(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (existing.receiver_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the borrower can share location for this loan.', code: 'FORBIDDEN' });
    }
    if (existing.status !== 'LENT' && existing.status !== 'RETURN_PENDING') {
      return res.status(409).json({
        error: 'Location sharing is only active while the item is lent.',
        code: 'LOCATION_NOT_ACTIVE',
      });
    }

    const parsed = locationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid latitude and longitude required.', code: 'VALIDATION_ERROR' });
    }

    const now = Date.now();
    const last = db.prepare(`
      SELECT recorded_at FROM lend_locations WHERE request_id = ? ORDER BY recorded_at DESC LIMIT 1
    `).get(requestId);
    if (last && now - Number(last.recorded_at) < LOCATION_MIN_INTERVAL_MS) {
      return res.status(429).json({
        error: 'Location updates are accepted at most once every 20 seconds.',
        code: 'RATE_LIMITED',
      });
    }

    const locId = newId('lloc');
    db.prepare(`
      INSERT INTO lend_locations (id, request_id, lat, lng, accuracy, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(locId, requestId, parsed.data.lat, parsed.data.lng, parsed.data.accuracy ?? null, now);

    // Keep latest + last 50 points only
    db.prepare(`
      DELETE FROM lend_locations
      WHERE request_id = ?
        AND id NOT IN (
          SELECT id FROM lend_locations WHERE request_id = ? ORDER BY recorded_at DESC, rowid DESC LIMIT ?
        )
    `).run(requestId, requestId, LOCATION_KEEP_COUNT);

    return res.status(201).json({ ok: true, id: locId, recordedAt: now });
  });

  router.get('/requests/:id/location', (req, res) => {
    const userSession = getUserSession(req);
    const adminSession = getAdminSession(req);
    if (!userSession && !adminSession) {
      return res.status(401).json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' });
    }

    const requestId = String(req.params.id || '').trim();
    const reqRow = getRequestWithJoins(requestId);
    if (!reqRow) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });

    const isLender = Boolean(userSession && userSession.user.id === reqRow.lender_id);
    if (!isLender && !adminSession) {
      return res.status(403).json({
        error: 'Live location is visible only to the lender and admin.',
        code: 'FORBIDDEN',
      });
    }

    const now = Date.now();
    const points = db.prepare(`
      SELECT id, lat, lng, accuracy, recorded_at
      FROM lend_locations
      WHERE request_id = ?
      ORDER BY recorded_at DESC
      LIMIT ?
    `).all(requestId, LOCATION_KEEP_COUNT);

    const latest = points[0] || null;
    const pickupLat = reqRow.pickup_lat !== null && reqRow.pickup_lat !== undefined ? Number(reqRow.pickup_lat) : null;
    const pickupLng = reqRow.pickup_lng !== null && reqRow.pickup_lng !== undefined ? Number(reqRow.pickup_lng) : null;
    const hasPickupCoords = pickupLat !== null && pickupLng !== null;

    let distanceMeters = null;
    if (latest && hasPickupCoords) {
      distanceMeters = haversineMeters(Number(latest.lat), Number(latest.lng), pickupLat, pickupLng);
    }

    const activeTracking = reqRow.status === 'LENT' || reqRow.status === 'RETURN_PENDING';
    const refTime = latest ? Number(latest.recorded_at) : Number(reqRow.lent_started_at || 0);
    const unavailable = activeTracking && (!latest || (refTime > 0 && now - refTime > LOCATION_SILENT_MS));

    res.json({
      serverTime: now,
      status: reqRow.status,
      latest: latest
        ? {
            lat: Number(latest.lat),
            lng: Number(latest.lng),
            accuracy: latest.accuracy !== null ? Number(latest.accuracy) : null,
            recordedAt: Number(latest.recorded_at),
          }
        : null,
      points: points.map((p) => ({
        lat: Number(p.lat),
        lng: Number(p.lng),
        accuracy: p.accuracy !== null ? Number(p.accuracy) : null,
        recordedAt: Number(p.recorded_at),
      })),
      pickup: hasPickupCoords ? { lat: pickupLat, lng: pickupLng, location: reqRow.pickup_location } : null,
      distanceMeters,
      nearPickup: distanceMeters !== null && distanceMeters <= 200,
      unavailable,
      unavailableSince: unavailable && refTime > 0 ? refTime : null,
      mapsUrl: latest
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latest.lat},${latest.lng}`)}`
        : null,
    });
  });

  // ---- Return (3 required steps: receiver tick + lender photo + lender confirm) ----

  router.post('/requests/:id/return-tick', requireUser, (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = getRequestWithJoins(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (existing.receiver_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the borrower can tick return.', code: 'FORBIDDEN' });
    }
    if (existing.status !== 'LENT' && existing.status !== 'RETURN_PENDING') {
      return res.status(409).json({
        error: `Cannot mark return in status ${existing.status}.`,
        code: 'INVALID_STATUS',
      });
    }

    const now = Date.now();
    const firstTick = !existing.receiver_return_ticked_at;
    db.prepare(`
      UPDATE lend_requests
      SET status = 'RETURN_PENDING',
          receiver_return_ticked_at = COALESCE(receiver_return_ticked_at, ?)
      WHERE id = ? AND status IN ('LENT','RETURN_PENDING') AND receiver_id = ?
    `).run(now, requestId, req.user.id);

    if (firstTick) {
      addLendEvent({
        requestId,
        itemId: existing.item_id,
        userId: req.user.id,
        event: 'RETURN_TICKED',
        details: `${firstName(req.user.name)} ticked "I have returned it". Waiting for lender photo and confirmation.`,
        now,
      });
      addLendAlert({
        userId: existing.lender_id,
        requestId,
        type: 'RETURN_TICKED',
        message: `${firstName(req.user.name)} says they returned ${existing.item_name}. Take a return photo and confirm receipt.`,
        dedupeKey: 'tick',
        now,
      });
      broadcastEvent('lend:update', { reason: 'return_tick', requestId });
    }

    return res.json({
      serverTime: now,
      request: formatRequestRow(getRequestWithJoins(requestId), 'receiver'),
    });
  });

  router.post('/requests/:id/return-photo', requireUser, handlePhoto('photo', true), async (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = getRequestWithJoins(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (existing.lender_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the lender can upload the return photo.', code: 'FORBIDDEN' });
    }
    if (existing.status !== 'LENT' && existing.status !== 'RETURN_PENDING') {
      return res.status(409).json({
        error: `Cannot upload return photo in status ${existing.status}.`,
        code: 'INVALID_STATUS',
      });
    }

    const parsed = returnPhotoMetaSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Choose condition: OK, Minor issue, or Damaged.', code: 'VALIDATION_ERROR' });
    }

    const note = parsed.data.note?.trim() || null;
    const photoKey = `lend/return/${requestId}/photo`;
    photoStore.put(photoKey, req.file.buffer, req.file.mimetype);

    // Existing AI vision + note check (8s timeout, fail-open, advisory)
    const aiResult = await inspectReturn({
      itemName: existing.item_name,
      photoBuffer: req.file.buffer,
      photoMimeType: req.file.mimetype,
      note,
    });

    const now = Date.now();
    const upd = db.prepare(`
      UPDATE lend_requests
      SET return_photo_key = ?,
          return_condition = ?,
          return_note = ?,
          return_ai_status = ?,
          return_ai_verdict = ?
      WHERE id = ? AND status IN ('LENT','RETURN_PENDING') AND lender_id = ?
    `).run(
      photoKey,
      parsed.data.condition,
      note,
      aiResult.aiStatus,
      aiResult.verdict ? JSON.stringify(aiResult.verdict) : null,
      requestId,
      req.user.id
    );

    if (upd.changes === 0) {
      photoStore.delete(photoKey);
      return res.status(409).json({ error: 'Loan status changed concurrently.', code: 'INVALID_STATUS' });
    }

    addLendEvent({
      requestId,
      itemId: existing.item_id,
      userId: req.user.id,
      event: 'RETURN_PHOTO',
      details: `Lender uploaded return photo (${parsed.data.condition})${note ? ` — ${note}` : ''}`,
      now,
    });
    addLendAlert({
      userId: existing.receiver_id,
      requestId,
      type: 'RETURN_PHOTO',
      message: `Lender photographed the returned ${existing.item_name} (${parsed.data.condition}).`,
      dedupeKey: 'photo',
      now,
    });

    broadcastEvent('lend:update', { reason: 'return_photo', requestId });
    return res.json({
      serverTime: now,
      request: formatRequestRow(getRequestWithJoins(requestId), 'lender'),
    });
  });

  router.post('/requests/:id/confirm-return', requireUser, (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = getRequestWithJoins(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (existing.lender_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the lender can confirm return receipt.', code: 'FORBIDDEN' });
    }
    if (!existing.receiver_return_ticked_at) {
      return res.status(409).json({
        error: 'The receiver must tick "I have returned it" first.',
        code: 'RECEIVER_TICK_REQUIRED',
      });
    }
    if (!existing.return_photo_key) {
      return res.status(409).json({
        error: 'Upload a return condition photo before confirming receipt.',
        code: 'RETURN_PHOTO_REQUIRED',
      });
    }
    if (existing.status !== 'RETURN_PENDING') {
      return res.status(409).json({
        error: `Cannot confirm return in status ${existing.status}.`,
        code: 'INVALID_STATUS',
      });
    }

    const now = Date.now();
    const wasLate = existing.due_at && now > Number(existing.due_at) ? 1 : 0;
    const verdict = parseJsonSafe(existing.return_ai_verdict);
    const vision = verdict?.vision || null;
    const noteCheck = verdict?.note || null;

    // Escalate-only rule (same threshold as existing /api/return)
    let nextItemStatus = 'AVAILABLE';
    let maintenanceReason = null;
    let nextFlag = existing.flag || null;

    if (existing.return_condition === 'DAMAGED') {
      nextItemStatus = 'MAINTENANCE';
      maintenanceReason = existing.return_note || 'Reported damaged on peer return';
      nextFlag = 'DAMAGED_REPORTED';
    }
    if (vision?.damaged === true && Number(vision.confidence) >= 0.75) {
      nextItemStatus = 'MAINTENANCE';
      maintenanceReason = maintenanceReason || `AI check: ${vision.observation}`;
      nextFlag = 'AI_DAMAGE';
    } else if (noteCheck?.severity === 'major') {
      nextItemStatus = 'MAINTENANCE';
      maintenanceReason = maintenanceReason || `Note flagged major (${noteCheck.category})`;
      nextFlag = nextFlag || 'NOTE_MAJOR';
    } else if (!nextFlag && vision?.damaged === true) {
      nextFlag = 'AI_DAMAGE';
    } else if (!nextFlag && vision?.item_matches === false) {
      nextFlag = 'PHOTO_MISMATCH';
    }

    const upd = db.prepare(`
      UPDATE lend_requests
      SET status = 'RETURNED',
          lender_confirmed_at = ?,
          returned_at = ?,
          was_late = ?,
          flag = ?
      WHERE id = ?
        AND status = 'RETURN_PENDING'
        AND receiver_return_ticked_at IS NOT NULL
        AND return_photo_key IS NOT NULL
        AND lender_id = ?
    `).run(now, now, wasLate, nextFlag, requestId, req.user.id);

    if (upd.changes === 0) {
      return res.status(409).json({ error: 'Return already confirmed or state changed.', code: 'RETURN_CONFLICT' });
    }

    db.prepare(`
      UPDATE items
      SET status = ?, maintenance_reason = ?, updated_at = ?
      WHERE id = ? AND status = 'BORROWED'
    `).run(nextItemStatus, maintenanceReason, now, existing.item_id);

    // Privacy rule: delete ALL location data for this loan when RETURNED
    db.prepare('DELETE FROM lend_locations WHERE request_id = ?').run(requestId);

    addLendEvent({
      requestId,
      itemId: existing.item_id,
      userId: req.user.id,
      event: 'RETURN_CONFIRMED',
      details: `Lender confirmed receipt (${wasLate ? 'late' : 'on time'})${nextItemStatus === 'MAINTENANCE' ? ' — moved to maintenance' : ''}. Location data deleted.`,
      now,
    });
    addLendAlert({
      userId: existing.receiver_id,
      requestId,
      type: 'RETURN_CONFIRMED',
      message: `Return confirmed for ${existing.item_name}. Live location sharing has ended and location data was deleted.`,
      dedupeKey: 'returned',
      now,
    });

    logActivity({
      itemId: existing.item_id,
      userId: existing.receiver_id,
      action: nextItemStatus === 'MAINTENANCE' ? 'MAINTENANCE' : 'RETURNED',
      details: `Peer return confirmed for ${existing.item_name} (${existing.return_condition}${wasLate ? ', late' : ', on time'})`,
    });

    broadcastEvent('wall:refresh', { reason: 'lend:returned', itemId: existing.item_id, nextItemStatus });
    broadcastEvent('lend:update', { reason: 'returned', requestId, itemId: existing.item_id });

    return res.json({
      serverTime: now,
      itemStatus: nextItemStatus,
      maintenanceReason,
      request: formatRequestRow(getRequestWithJoins(requestId), 'lender'),
    });
  });

  router.post('/requests/:id/report-not-returned', requireUser, (req, res) => {
    const requestId = String(req.params.id || '').trim();
    const existing = getRequestWithJoins(requestId);
    if (!existing) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });
    if (existing.lender_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the lender can report an unreturned item.', code: 'FORBIDDEN' });
    }
    const now = Date.now();
    if (existing.status !== 'LENT' && existing.status !== 'RETURN_PENDING') {
      return res.status(409).json({ error: 'Only active loans can be reported.', code: 'INVALID_STATUS' });
    }
    if (!existing.due_at || now <= Number(existing.due_at)) {
      return res.status(409).json({ error: 'This loan is not overdue yet.', code: 'NOT_OVERDUE' });
    }

    db.prepare(`UPDATE lend_requests SET flag = 'NOT_RETURNED_REPORTED' WHERE id = ?`).run(requestId);

    addLendEvent({
      requestId,
      itemId: existing.item_id,
      userId: req.user.id,
      event: 'REPORTED_NOT_RETURNED',
      details: 'Lender reported item as not returned. Flagged for admin review.',
      now,
    });
    addLendAlert({
      userId: existing.receiver_id,
      requestId,
      type: 'REPORTED_NOT_RETURNED',
      message: `${existing.item_name} was reported as not returned. Please contact the lender immediately.`,
      dedupeKey: 'reported',
      now,
    });
    logActivity({
      itemId: existing.item_id,
      userId: existing.receiver_id,
      action: 'FLAGGED',
      details: `NOT_RETURNED_REPORTED: Lender reported ${existing.item_name} not returned`,
    });

    broadcastEvent('lend:update', { reason: 'reported', requestId });
    return res.json({
      serverTime: now,
      request: formatRequestRow(getRequestWithJoins(requestId), 'lender'),
    });
  });

  // ---- Authorized Photos ----

  router.get('/photos/:requestId/:kind', (req, res) => {
    const userSession = getUserSession(req);
    const adminSession = getAdminSession(req);
    if (!userSession && !adminSession) {
      return res.status(401).json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' });
    }

    const { requestId, kind } = req.params;
    if (kind !== 'pickup' && kind !== 'return') {
      return res.status(400).json({ error: 'Invalid photo kind.', code: 'INVALID_KIND' });
    }

    const reqRow = db.prepare(`
      SELECT lender_id, receiver_id, pickup_photo_key, return_photo_key FROM lend_requests WHERE id = ?
    `).get(requestId);
    if (!reqRow) return res.status(404).json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' });

    const isParty = Boolean(
      userSession && (userSession.user.id === reqRow.lender_id || userSession.user.id === reqRow.receiver_id)
    );
    if (!isParty && !adminSession) {
      return res.status(403).json({ error: 'Not authorized to view this photo.', code: 'FORBIDDEN' });
    }

    const key = kind === 'pickup' ? reqRow.pickup_photo_key : reqRow.return_photo_key;
    if (!key) return res.status(404).json({ error: 'Photo not found.', code: 'PHOTO_NOT_FOUND' });

    const stored = photoStore.get(key);
    if (!stored) return res.status(404).json({ error: 'Photo missing from storage.', code: 'PHOTO_NOT_FOUND' });

    res.setHeader('Content-Type', stored.contentType);
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.send(stored.data);
  });

  // ---- Reads ----

  router.get('/lender', requireUser, (req, res) => {
    const now = Date.now();
    const myItems = db.prepare(`
      SELECT
        i.id, i.name, i.category, i.status, i.maintenance_reason, i.updated_at,
        io.owner_phone, io.pickup_location, io.pickup_lat, io.pickup_lng, io.description, io.created_at,
        (SELECT COUNT(*) FROM lend_requests lr WHERE lr.item_id = i.id AND lr.status IN (${OPEN_SQL_LIST})) AS open_count
      FROM item_owners io
      JOIN items i ON i.id = io.item_id
      WHERE io.owner_id = ?
      ORDER BY io.created_at DESC
    `).all(req.user.id);

    const requestRows = db.prepare(`
      SELECT
        lr.*,
        i.name AS item_name,
        i.category AS item_category,
        i.status AS item_status,
        io.pickup_location,
        io.pickup_lat,
        io.pickup_lng,
        io.owner_phone AS lender_phone,
        lu.name AS lender_name,
        ru.name AS receiver_name
      FROM lend_requests lr
      JOIN items i ON i.id = lr.item_id
      JOIN item_owners io ON io.item_id = lr.item_id
      JOIN users lu ON lu.id = lr.lender_id
      JOIN users ru ON ru.id = lr.receiver_id
      WHERE lr.lender_id = ?
      ORDER BY lr.locked_at DESC
      LIMIT 60
    `).all(req.user.id);

    const formatted = requestRows.map((r) => formatRequestRow(r, 'lender'));
    const alerts = db.prepare(`
      SELECT * FROM lend_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 40
    `).all(req.user.id);
    const contact = db.prepare('SELECT phone FROM lend_contacts WHERE user_id = ?').get(req.user.id);

    res.json({
      serverTime: now,
      contactPhone: contact?.phone || null,
      items: myItems.map((i) => {
        const hasPhoto = Boolean(db.prepare('SELECT 1 FROM photos WHERE key = ?').get(`lend/item/${i.id}/photo`));
        return {
          id: i.id,
          name: i.name,
          category: i.category,
          status: i.status,
          maintenanceReason: i.maintenance_reason || null,
          isWithdrawn: i.status === 'MAINTENANCE' && i.maintenance_reason === WITHDRAWN_REASON,
          hasOpenLoan: Number(i.open_count || 0) > 0,
          ownerPhone: i.owner_phone,
          pickupLocation: i.pickup_location,
          pickupLat: i.pickup_lat !== null ? Number(i.pickup_lat) : null,
          pickupLng: i.pickup_lng !== null ? Number(i.pickup_lng) : null,
          description: i.description || null,
          hasPhoto,
          photoUrl: hasPhoto ? `/api/lend/items/${i.id}/photo` : null,
          createdAt: Number(i.created_at),
        };
      }),
      openRequests: formatted.filter((r) => OPEN_STATUSES.includes(r.status)),
      pastRequests: formatted.filter((r) => !OPEN_STATUSES.includes(r.status)),
      alerts: alerts.map((a) => ({
        id: a.id,
        requestId: a.request_id,
        type: a.type,
        message: a.message,
        createdAt: Number(a.created_at),
        readAt: a.read_at ? Number(a.read_at) : null,
      })),
      unreadCount: alerts.filter((a) => !a.read_at).length,
    });
  });

  router.get('/receiver', requireUser, (req, res) => {
    const now = Date.now();
    const requestRows = db.prepare(`
      SELECT
        lr.*,
        i.name AS item_name,
        i.category AS item_category,
        i.status AS item_status,
        io.pickup_location,
        io.pickup_lat,
        io.pickup_lng,
        io.owner_phone AS lender_phone,
        lu.name AS lender_name,
        ru.name AS receiver_name
      FROM lend_requests lr
      JOIN items i ON i.id = lr.item_id
      JOIN item_owners io ON io.item_id = lr.item_id
      JOIN users lu ON lu.id = lr.lender_id
      JOIN users ru ON ru.id = lr.receiver_id
      WHERE lr.receiver_id = ?
      ORDER BY lr.locked_at DESC
      LIMIT 60
    `).all(req.user.id);

    const formatted = requestRows.map((r) => formatRequestRow(r, 'receiver'));
    const alerts = db.prepare(`
      SELECT * FROM lend_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 40
    `).all(req.user.id);
    const contact = db.prepare('SELECT phone FROM lend_contacts WHERE user_id = ?').get(req.user.id);

    res.json({
      serverTime: now,
      contactPhone: contact?.phone || null,
      loopScore: computeLoopScore(req.user.id),
      openRequests: formatted.filter((r) => OPEN_STATUSES.includes(r.status)),
      history: formatted.filter((r) => !OPEN_STATUSES.includes(r.status)),
      alerts: alerts.map((a) => ({
        id: a.id,
        requestId: a.request_id,
        type: a.type,
        message: a.message,
        createdAt: Number(a.created_at),
        readAt: a.read_at ? Number(a.read_at) : null,
      })),
      unreadCount: alerts.filter((a) => !a.read_at).length,
    });
  });

  router.get('/requests/:id/timeline', (req, res) => {
    const userSession = getUserSession(req);
    const adminSession = getAdminSession(req);
    if (!userSession && !adminSession) {
      return res.status(401).json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' });
    }

    const requestId = String(req.params.id || '').trim();
    const reqRow = getRequestWithJoins(requestId);
    if (!reqRow) return res.status(404).json({ error: 'Lending request not found.', code: 'REQUEST_NOT_FOUND' });

    const isLender = Boolean(userSession && userSession.user.id === reqRow.lender_id);
    const isReceiver = Boolean(userSession && userSession.user.id === reqRow.receiver_id);
    if (!isLender && !isReceiver && !adminSession) {
      return res.status(403).json({ error: 'Only the loan parties or admin can view this timeline.', code: 'FORBIDDEN' });
    }

    const events = db.prepare(`
      SELECT id, request_id, item_id, user_id, event, details, created_at
      FROM lend_events
      WHERE request_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(requestId);

    const role = isLender ? 'lender' : isReceiver ? 'receiver' : 'admin';
    res.json({
      serverTime: Date.now(),
      request: formatRequestRow(reqRow, role),
      events: events.map((e) => ({
        id: e.id,
        requestId: e.request_id,
        itemId: e.item_id,
        userId: e.user_id || null,
        event: e.event,
        details: e.details || null,
        createdAt: Number(e.created_at),
      })),
    });
  });

  router.get('/alerts', requireUser, (req, res) => {
    const alerts = db.prepare(`
      SELECT * FROM lend_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 50
    `).all(req.user.id);
    res.json({
      serverTime: Date.now(),
      alerts: alerts.map((a) => ({
        id: a.id,
        requestId: a.request_id,
        type: a.type,
        message: a.message,
        createdAt: Number(a.created_at),
        readAt: a.read_at ? Number(a.read_at) : null,
      })),
      unreadCount: alerts.filter((a) => !a.read_at).length,
    });
  });

  router.post('/alerts/read', requireUser, (req, res) => {
    const now = Date.now();
    const ids = Array.isArray(req.body?.alertIds) ? req.body.alertIds.map(String) : [];
    if (ids.length > 0) {
      const stmt = db.prepare(`
        UPDATE lend_alerts SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL
      `);
      for (const id of ids) {
        stmt.run(now, id, req.user.id);
      }
    } else {
      db.prepare(`UPDATE lend_alerts SET read_at = ? WHERE user_id = ? AND read_at IS NULL`).run(now, req.user.id);
    }
    res.json({ ok: true, readAt: now });
  });

  // ---- Admin helper for flagged peer-lending requests ----
  router.get('/admin/flagged', requireAdmin, (_req, res) => {
    const rows = db.prepare(`
      SELECT
        lr.*,
        i.name AS item_name,
        i.category AS item_category,
        i.status AS item_status,
        io.pickup_location,
        io.pickup_lat,
        io.pickup_lng,
        io.owner_phone AS lender_phone,
        lu.name AS lender_name,
        ru.name AS receiver_name
      FROM lend_requests lr
      JOIN items i ON i.id = lr.item_id
      JOIN item_owners io ON io.item_id = lr.item_id
      JOIN users lu ON lu.id = lr.lender_id
      JOIN users ru ON ru.id = lr.receiver_id
      WHERE lr.flag IS NOT NULL
      ORDER BY lr.locked_at DESC
      LIMIT 50
    `).all();
    res.json({
      serverTime: Date.now(),
      flagged: rows.map((r) => formatRequestRow(r, 'admin')),
    });
  });

  // ---- Admin-only cleanup for automated test script (LEND_ prefix guard) ----
  router.delete('/admin/cleanup', requireAdmin, (req, res) => {
    const prefix = String(req.query.prefix || '').toUpperCase();
    if (!prefix.startsWith('LEND_')) {
      return res.status(400).json({ error: 'Only LEND_ prefixed test accounts may be bulk deleted.', code: 'INVALID_PREFIX' });
    }
    const users = db.prepare('SELECT id FROM users WHERE student_id LIKE ?').all(`${prefix}%`);
    let deletedItems = 0;
    for (const u of users) {
      const owned = db.prepare('SELECT item_id FROM item_owners WHERE owner_id = ?').all(u.id);
      for (const o of owned) {
        const reqs = db.prepare('SELECT id, pickup_photo_key, return_photo_key FROM lend_requests WHERE item_id = ?').all(o.item_id);
        for (const r of reqs) {
          if (r.pickup_photo_key) photoStore.delete(r.pickup_photo_key);
          if (r.return_photo_key) photoStore.delete(r.return_photo_key);
          db.prepare('DELETE FROM lend_locations WHERE request_id = ?').run(r.id);
          db.prepare('DELETE FROM lend_alerts WHERE request_id = ?').run(r.id);
          db.prepare('DELETE FROM lend_events WHERE request_id = ?').run(r.id);
          db.prepare('DELETE FROM lend_extensions WHERE request_id = ?').run(r.id);
        }
        photoStore.delete(`lend/item/${o.item_id}/photo`);
        db.prepare('DELETE FROM lend_requests WHERE item_id = ?').run(o.item_id);
        db.prepare('DELETE FROM item_owners WHERE item_id = ?').run(o.item_id);
        db.prepare('DELETE FROM activity_logs WHERE item_id = ?').run(o.item_id);
        db.prepare('DELETE FROM borrow_records WHERE item_id = ?').run(o.item_id);
        db.prepare('DELETE FROM items WHERE id = ?').run(o.item_id);
        deletedItems += 1;
      }
      const rxReqs = db.prepare('SELECT id, pickup_photo_key, return_photo_key FROM lend_requests WHERE receiver_id = ?').all(u.id);
      for (const r of rxReqs) {
        if (r.pickup_photo_key) photoStore.delete(r.pickup_photo_key);
        if (r.return_photo_key) photoStore.delete(r.return_photo_key);
        db.prepare('DELETE FROM lend_locations WHERE request_id = ?').run(r.id);
        db.prepare('DELETE FROM lend_alerts WHERE request_id = ?').run(r.id);
        db.prepare('DELETE FROM lend_events WHERE request_id = ?').run(r.id);
        db.prepare('DELETE FROM lend_extensions WHERE request_id = ?').run(r.id);
        db.prepare('DELETE FROM lend_requests WHERE id = ?').run(r.id);
      }
      db.prepare('DELETE FROM lend_alerts WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM lend_contacts WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM activity_logs WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
    }
    broadcastEvent('wall:refresh', { reason: 'lend:cleanup' });
    res.json({ ok: true, deletedUsers: users.length, deletedItems });
  });

  return router;
}
