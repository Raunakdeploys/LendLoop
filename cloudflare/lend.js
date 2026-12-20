// Additive Peer-to-Peer Lending module for Cloudflare Worker + SQLite Durable Object (DeskRoom).
// Reuses DeskRoom's existing auth, photos table, AI inspection, broadcast, and { error, code } format.

const PICKUP_WINDOW_MS = 30 * 60 * 1000;
const MAX_DURATION_MINUTES = 48 * 60;
const MAX_TOTAL_LENT_MINUTES = 72 * 60;
const MAX_EXTENSIONS = 3;
const MAX_OPEN_PER_RECEIVER = 3;
const LOCATION_SILENT_MS = 5 * 60 * 1000;
const LOCATION_MIN_INTERVAL_MS = 15 * 1000;
const LOCATION_KEEP_COUNT = 51;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const OPEN_STATUSES = ['LOCKED', 'PICKUP_SUBMITTED', 'LENT', 'RETURN_PENDING'];
const OPEN_SQL_LIST = "'LOCKED','PICKUP_SUBMITTED','LENT','RETURN_PENDING'";
const WITHDRAWN_REASON = 'Withdrawn by owner';
const PHONE_REGEX = /^\+?\d{8,15}$/;
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function normalizePhone(raw) {
  return String(raw || '').trim().replace(/[\s()-]/g, '');
}

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function firstName(fullName) {
  if (!fullName) return 'Borrower';
  return String(fullName).trim().split(/\s+/)[0] || 'Borrower';
}

function randomHex(byteLen = 5) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function newId(prefix) {
  return `${prefix}_${Date.now()}_${randomHex(5)}`;
}

function generateCode(length = 6) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function formatClockHHMM(epochMs) {
  if (!epochMs) return '—';
  const d = new Date(epochMs);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function parseJsonSafe(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// ---------- Schema (mirrors migrations/0002_lending.sql) ----------

export function initLendSchema(sql) {
  sql.exec(`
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

function addEvent(sql, { requestId, itemId, userId = null, event, details = null, now = Date.now() }) {
  sql.exec(
    `INSERT INTO lend_events (id, request_id, item_id, user_id, event, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    newId('lev'), requestId, itemId, userId, event, details, now
  );
}

function addAlert(sql, { userId, requestId, type, message, dedupeKey, now = Date.now() }) {
  const res = sql.exec(
    `INSERT OR IGNORE INTO lend_alerts (id, user_id, request_id, type, message, dedupe_key, created_at, read_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    newId('lal'), userId, requestId, type, message, String(dedupeKey), now
  );
  return res.rowsWritten > 0;
}

function expireOne(sql, row, now) {
  const res = sql.exec(
    `UPDATE lend_requests SET status = 'EXPIRED' WHERE id = ? AND status = 'LOCKED' AND pickup_deadline <= ?`,
    row.id, now
  );
  if (res.rowsWritten === 0) return false;
  sql.exec(`UPDATE items SET status = 'AVAILABLE', updated_at = ? WHERE id = ? AND status = 'BORROWED'`, now, row.item_id);
  addEvent(sql, {
    requestId: row.id, itemId: row.item_id, event: 'EXPIRED',
    details: 'No pickup photo within 30 minutes — item released back to browse.', now,
  });
  addAlert(sql, {
    userId: row.lender_id, requestId: row.id, type: 'EXPIRED',
    message: `${row.item_name || row.item_id} lock expired (no pickup photo).`,
    dedupeKey: 'expired_lender', now,
  });
  addAlert(sql, {
    userId: row.receiver_id, requestId: row.id, type: 'EXPIRED',
    message: `Your 30-minute pickup window for ${row.item_name || row.item_id} expired.`,
    dedupeKey: 'expired_receiver', now,
  });
  return true;
}

export function lendHousekeeping(sql, now = Date.now(), broadcast = null) {
  let expiredCount = 0;
  let alertsCreated = 0;

  const stale = sql.exec(
    `SELECT lr.id, lr.item_id, lr.lender_id, lr.receiver_id, lr.pickup_deadline, i.name AS item_name
     FROM lend_requests lr JOIN items i ON i.id = lr.item_id
     WHERE lr.status = 'LOCKED' AND lr.pickup_deadline <= ?`,
    now
  ).toArray();
  for (const row of stale) {
    if (expireOne(sql, row, now)) expiredCount += 1;
  }

  const pendingConfirm = sql.exec(
    `SELECT lr.id, lr.item_id, lr.lender_id, lr.pickup_submitted_at, i.name AS item_name
     FROM lend_requests lr JOIN items i ON i.id = lr.item_id
     WHERE lr.status = 'PICKUP_SUBMITTED' AND lr.pickup_submitted_at IS NOT NULL`
  ).toArray();
  for (const row of pendingConfirm) {
    const elapsed = now - Number(row.pickup_submitted_at);
    if (elapsed >= 5 * 60 * 1000 && addAlert(sql, {
      userId: row.lender_id, requestId: row.id, type: 'HANDOVER_REMINDER',
      message: `Pickup photo waiting 5+ min for ${row.item_name}. Confirm handover to start the timer.`,
      dedupeKey: '5m', now,
    })) alertsCreated += 1;
    if (elapsed >= 15 * 60 * 1000 && addAlert(sql, {
      userId: row.lender_id, requestId: row.id, type: 'HANDOVER_REMINDER',
      message: `Pickup photo waiting 15+ min for ${row.item_name}. Confirm handover or cancel.`,
      dedupeKey: '15m', now,
    })) alertsCreated += 1;
  }

  const active = sql.exec(
    `SELECT lr.id, lr.item_id, lr.lender_id, lr.receiver_id, lr.due_at, lr.lent_started_at, lr.status,
            i.name AS item_name, u.name AS receiver_name
     FROM lend_requests lr JOIN items i ON i.id = lr.item_id JOIN users u ON u.id = lr.receiver_id
     WHERE lr.status IN ('LENT','RETURN_PENDING') AND lr.due_at IS NOT NULL`
  ).toArray();
  for (const row of active) {
    const dueAt = Number(row.due_at);
    const remain = dueAt - now;
    if (remain > 0 && remain <= 15 * 60 * 1000 && addAlert(sql, {
      userId: row.receiver_id, requestId: row.id, type: 'DUE_SOON',
      message: `Return ${row.item_name} by ${formatClockHHMM(dueAt)}.`, dedupeKey: '15m', now,
    })) alertsCreated += 1;
    if (remain > 0 && remain <= 5 * 60 * 1000 && addAlert(sql, {
      userId: row.receiver_id, requestId: row.id, type: 'DUE_SOON',
      message: `Urgent: return ${row.item_name} by ${formatClockHHMM(dueAt)} (under 5 min left).`, dedupeKey: '5m', now,
    })) alertsCreated += 1;
    if (now > dueAt) {
      const hourBucket = Math.floor((now - dueAt) / (60 * 60 * 1000));
      if (addAlert(sql, {
        userId: row.lender_id, requestId: row.id, type: 'OVERDUE',
        message: hourBucket === 0
          ? `Not returned yet: ${row.item_name} (${firstName(row.receiver_name)}) was due ${formatClockHHMM(dueAt)}.`
          : `Overdue reminder (${hourBucket}h+): ${row.item_name} is still not returned.`,
        dedupeKey: `h${hourBucket}`, now,
      })) alertsCreated += 1;
      if (hourBucket === 0) {
        addAlert(sql, {
          userId: row.receiver_id, requestId: row.id, type: 'OVERDUE',
          message: `Overdue: please return ${row.item_name} immediately.`, dedupeKey: 'rx_h0', now,
        });
        const hasEvt = sql.exec(`SELECT 1 FROM lend_events WHERE request_id = ? AND event = 'OVERDUE' LIMIT 1`, row.id).toArray();
        if (!hasEvt.length) {
          addEvent(sql, { requestId: row.id, itemId: row.item_id, event: 'OVERDUE', details: `Due time passed without confirmed return.`, now });
        }
      }
    }
    const loc = sql.exec(`SELECT recorded_at FROM lend_locations WHERE request_id = ? ORDER BY recorded_at DESC LIMIT 1`, row.id).toArray()[0];
    const refTime = loc?.recorded_at ? Number(loc.recorded_at) : Number(row.lent_started_at || 0);
    if (refTime > 0 && now - refTime > LOCATION_SILENT_MS) {
      addAlert(sql, {
        userId: row.lender_id, requestId: row.id, type: 'LOCATION_UNAVAILABLE',
        message: `Location unavailable since ${formatClockHHMM(refTime)} for ${row.item_name}.`,
        dedupeKey: `since_${Math.floor(refTime / 60000)}`, now,
      });
    }
  }

  if (expiredCount > 0 && typeof broadcast === 'function') {
    broadcast('wall:refresh', { reason: 'lend:expired', count: expiredCount });
    broadcast('lend:update', { reason: 'expired' });
  }
  return { expiredCount, alertsCreated };
}

function getRequestRow(sql, requestId) {
  return sql.exec(
    `SELECT lr.*, i.name AS item_name, i.category AS item_category, i.status AS item_status,
            io.pickup_location, io.pickup_lat, io.pickup_lng, io.owner_phone AS lender_phone,
            lu.name AS lender_name, ru.name AS receiver_name
     FROM lend_requests lr
     JOIN items i ON i.id = lr.item_id
     JOIN item_owners io ON io.item_id = lr.item_id
     JOIN users lu ON lu.id = lr.lender_id
     JOIN users ru ON ru.id = lr.receiver_id
     WHERE lr.id = ?`,
    requestId
  ).toArray()[0] || null;
}

function formatReq(sql, r, viewerRole) {
  const exts = sql.exec(
    `SELECT id, minutes, reason, status, requested_at, decided_at FROM lend_extensions WHERE request_id = ? ORDER BY requested_at DESC`,
    r.id
  ).toArray();
  const pending = exts.find((e) => e.status === 'PENDING') || null;
  const hasPhoto = sql.exec('SELECT 1 FROM photos WHERE key = ?', `lend/item/${r.item_id}/photo`).toArray().length > 0;
  return {
    id: r.id,
    itemId: r.item_id,
    itemName: r.item_name,
    itemCategory: r.item_category,
    itemStatus: r.item_status,
    pickupLocation: r.pickup_location,
    pickupLat: r.pickup_lat !== null && r.pickup_lat !== undefined ? Number(r.pickup_lat) : null,
    pickupLng: r.pickup_lng !== null && r.pickup_lng !== undefined ? Number(r.pickup_lng) : null,
    itemPhotoUrl: hasPhoto ? `/api/lend/items/${r.item_id}/photo` : null,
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
    extensions: exts.map((e) => ({
      id: e.id, minutes: Number(e.minutes), reason: e.reason || null, status: e.status,
      requestedAt: Number(e.requested_at), decidedAt: e.decided_at ? Number(e.decided_at) : null,
    })),
    pendingExtension: pending ? {
      id: pending.id, minutes: Number(pending.minutes), reason: pending.reason || null,
      status: pending.status, requestedAt: Number(pending.requested_at),
    } : null,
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
}

async function readValidPhoto(file) {
  if (!file || typeof file === 'string') return null;
  if (!ALLOWED_MIME.has(file.type)) {
    return { error: 'Only JPEG, PNG, or WebP photos are allowed.', code: 'INVALID_FILE_TYPE' };
  }
  if (file.size > MAX_PHOTO_BYTES) {
    return { error: 'Photo must be 3MB or smaller.', code: 'PHOTO_TOO_LARGE' };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { bytes, type: file.type };
}

export async function handleLendRequest(desk, request, url) {
  const sql = desk.sql;
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const sub = pathname.replace(/^\/api\/lend/, '') || '/';
  const now = Date.now();
  const broadcast = (t, p) => desk.broadcast(t, p);

  // Always run housekeeping before serving any /api/lend endpoint
  lendHousekeeping(sql, now, broadcast);

  // GET /api/lend/items/:id/photo
  const itemPhotoMatch = sub.match(/^\/items\/([^/]+)\/photo$/);
  if (method === 'GET' && itemPhotoMatch) {
    const code = normalizeCode(itemPhotoMatch[1]);
    const row = sql.exec('SELECT content_type, data FROM photos WHERE key = ?', `lend/item/${code}/photo`).toArray()[0];
    if (!row) return json({ error: 'No listing photo.', code: 'PHOTO_NOT_FOUND' }, 404);
    return new Response(new Uint8Array(row.data), {
      headers: { 'Content-Type': row.content_type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=300' },
    });
  }

  // GET /api/lend/browse (zero PII)
  if (method === 'GET' && sub === '/browse') {
    const s = await desk.getUserSession(request);
    const viewerId = s?.user?.id || null;
    const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
    const cat = String(url.searchParams.get('category') || '').trim().toLowerCase();
    const rows = sql.exec(
      `SELECT i.id, i.name, i.category, i.status, i.maintenance_reason,
              io.owner_id, io.pickup_location, io.description,
              lr.status AS open_status, lr.due_at, lr.pickup_deadline
       FROM item_owners io
       JOIN items i ON i.id = io.item_id
       LEFT JOIN lend_requests lr ON lr.item_id = i.id AND lr.status IN (${OPEN_SQL_LIST})
       ORDER BY i.created_at DESC`
    ).toArray();
    const items = [];
    for (const r of rows) {
      if (viewerId && r.owner_id === viewerId) continue;
      if (r.status === 'MAINTENANCE') continue;
      if (q && !`${r.name} ${r.category} ${r.pickup_location} ${r.description || ''}`.toLowerCase().includes(q)) continue;
      if (cat && cat !== 'all' && r.category.toLowerCase() !== cat) continue;
      const inProgress = r.status === 'BORROWED' || Boolean(r.open_status);
      const backAroundAt = inProgress ? Number(r.due_at || r.pickup_deadline || 0) || null : null;
      const hasPhoto = sql.exec('SELECT 1 FROM photos WHERE key = ?', `lend/item/${r.id}/photo`).toArray().length > 0;
      items.push({
        id: r.id, name: r.name, category: r.category, pickupLocation: r.pickup_location,
        description: r.description || null, hasPhoto, photoUrl: hasPhoto ? `/api/lend/items/${r.id}/photo` : null,
        state: inProgress ? 'IN_PROGRESS' : 'AVAILABLE', backAroundAt,
        backAroundLabel: backAroundAt ? formatClockHHMM(backAroundAt) : null,
      });
    }
    return json({ serverTime: now, items });
  }

  // POST /api/lend/items
  if (method === 'POST' && sub === '/items') {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const ct = request.headers.get('Content-Type') || '';
    let body = {};
    let photo = null;
    if (ct.includes('multipart/form-data')) {
      const form = await request.formData();
      body = Object.fromEntries(form.entries());
      const pf = form.get('photo');
      if (pf && typeof pf !== 'string') {
        const res = await readValidPhoto(pf);
        if (res?.error) return json({ error: res.error, code: res.code }, 400);
        photo = res;
      }
    } else {
      body = await request.json().catch(() => ({}));
    }
    const name = String(body.name || '').trim();
    const category = String(body.category || '').trim();
    const pickupLocation = String(body.pickupLocation || '').trim();
    const phone = normalizePhone(body.phone);
    const description = String(body.description || '').trim().slice(0, 500) || null;
    const pickupLat = body.pickupLat !== undefined && body.pickupLat !== '' && body.pickupLat !== null ? Number(body.pickupLat) : null;
    const pickupLng = body.pickupLng !== undefined && body.pickupLng !== '' && body.pickupLng !== null ? Number(body.pickupLng) : null;

    if (name.length < 2 || category.length < 2 || pickupLocation.length < 2) {
      return json({ error: 'Name, category, and pickup location are required.', code: 'VALIDATION_ERROR' }, 400);
    }
    if (!PHONE_REGEX.test(phone)) {
      return json({ error: 'Enter a valid phone number (8–15 digits, optional leading +).', code: 'VALIDATION_ERROR' }, 400);
    }
    if ((pickupLat !== null && (!Number.isFinite(pickupLat) || pickupLat < -90 || pickupLat > 90)) ||
        (pickupLng !== null && (!Number.isFinite(pickupLng) || pickupLng < -180 || pickupLng > 180))) {
      return json({ error: 'Invalid GPS coordinates.', code: 'VALIDATION_ERROR' }, 400);
    }

    let code = generateCode(6);
    for (let i = 0; i < 6; i += 1) {
      if (!sql.exec('SELECT 1 FROM items WHERE id = ?', code).toArray().length) break;
      code = generateCode(6);
    }
    sql.exec(
      `INSERT INTO items (id, name, category, location, status, maintenance_reason, owner_user_id, owner_name, owner_phone, pricing_mode, price_amount, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?, ?, 'FREE', 0, ?, ?)`,
      code, name, category, pickupLocation, s.user.id, s.user.name, phone, now, now
    );
    sql.exec(
      `INSERT INTO item_owners (item_id, owner_id, owner_phone, pickup_location, pickup_lat, pickup_lng, description, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      code, s.user.id, phone, pickupLocation, pickupLat, pickupLng, description, now
    );
    sql.exec(
      `INSERT INTO lend_contacts (user_id, phone, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET phone = excluded.phone, updated_at = excluded.updated_at`,
      s.user.id, phone, now
    );
    if (photo) {
      sql.exec(
        `INSERT INTO photos (key, content_type, data, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, created_at = excluded.created_at`,
        `lend/item/${code}/photo`, photo.type, photo.bytes, now
      );
    }
    desk.log('REGISTERED', `${firstName(s.user.name)} listed ${name} for peer lending`, code, s.user.id);
    broadcast('wall:refresh', { reason: 'lend:item:add', itemId: code });
    return json({
      item: {
        id: code, name, category, pickupLocation, pickupLat, pickupLng, description, ownerPhone: phone,
        status: 'AVAILABLE', hasPhoto: Boolean(photo), photoUrl: photo ? `/api/lend/items/${code}/photo` : null, createdAt: now,
      },
    }, 201);
  }

  // POST /api/lend/items/:id/withdraw & /relist
  const itemActionMatch = sub.match(/^\/items\/([^/]+)\/(withdraw|relist)$/);
  if (method === 'POST' && itemActionMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const code = normalizeCode(itemActionMatch[1]);
    const action = itemActionMatch[2];
    const owner = sql.exec('SELECT * FROM item_owners WHERE item_id = ?', code).toArray()[0];
    if (!owner) return json({ error: 'Peer-lent item not found.', code: 'ITEM_NOT_FOUND' }, 404);
    if (owner.owner_id !== s.user.id) return json({ error: 'Only the owner can perform this action.', code: 'FORBIDDEN' }, 403);

    if (action === 'withdraw') {
      const open = sql.exec(`SELECT id FROM lend_requests WHERE item_id = ? AND status IN (${OPEN_SQL_LIST}) LIMIT 1`, code).toArray();
      if (open.length) return json({ error: 'Cannot withdraw while a request or loan is open.', code: 'OPEN_LOAN_EXISTS' }, 409);
      const upd = sql.exec(
        `UPDATE items SET status = 'MAINTENANCE', maintenance_reason = ?, updated_at = ? WHERE id = ? AND status = 'AVAILABLE'`,
        WITHDRAWN_REASON, now, code
      );
      if (upd.rowsWritten === 0) return json({ error: 'Item is not available to withdraw.', code: 'ITEM_NOT_AVAILABLE' }, 409);
      broadcast('wall:refresh', { reason: 'lend:item:withdraw', itemId: code });
      return json({ ok: true, itemId: code, status: 'MAINTENANCE', maintenanceReason: WITHDRAWN_REASON });
    }
    const upd = sql.exec(
      `UPDATE items SET status = 'AVAILABLE', maintenance_reason = NULL, updated_at = ? WHERE id = ? AND status = 'MAINTENANCE' AND maintenance_reason = ?`,
      now, code, WITHDRAWN_REASON
    );
    if (upd.rowsWritten === 0) return json({ error: 'Only items withdrawn by the owner can be re-listed.', code: 'CANNOT_RELIST' }, 409);
    broadcast('wall:refresh', { reason: 'lend:item:relist', itemId: code });
    return json({ ok: true, itemId: code, status: 'AVAILABLE' });
  }

  // POST /api/lend/requests (Lock)
  if (method === 'POST' && sub === '/requests') {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const body = await request.json().catch(() => ({}));
    const itemId = normalizeCode(body.itemId);
    const durationMinutes = Math.round(Number(body.durationMinutes || 0));
    const phone = normalizePhone(body.phone);
    if (!itemId || !Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > MAX_DURATION_MINUTES) {
      return json({ error: 'Valid item and duration (1–2880 min) required.', code: 'VALIDATION_ERROR' }, 400);
    }
    if (!PHONE_REGEX.test(phone)) {
      return json({ error: 'Enter a valid phone number (8–15 digits).', code: 'VALIDATION_ERROR' }, 400);
    }
    if (body.locationConsent !== true) {
      return json({ error: 'Live location sharing consent is required.', code: 'VALIDATION_ERROR' }, 400);
    }
    const ownerRow = sql.exec(
      `SELECT io.*, i.name AS item_name, i.status AS item_status, i.maintenance_reason, u.name AS lender_name
       FROM item_owners io JOIN items i ON i.id = io.item_id JOIN users u ON u.id = io.owner_id WHERE io.item_id = ?`,
      itemId
    ).toArray()[0];
    if (!ownerRow) return json({ error: 'Peer-lent item not found.', code: 'ITEM_NOT_FOUND' }, 404);
    if (ownerRow.owner_id === s.user.id) return json({ error: 'You cannot borrow your own item.', code: 'OWN_ITEM' }, 403);
    if (ownerRow.item_status === 'MAINTENANCE' && ownerRow.maintenance_reason === WITHDRAWN_REASON) {
      return json({ error: 'Item has been withdrawn.', code: 'ITEM_WITHDRAWN' }, 409);
    }
    const openCnt = Number(sql.exec(`SELECT COUNT(*) AS c FROM lend_requests WHERE receiver_id = ? AND status IN (${OPEN_SQL_LIST})`, s.user.id).one().c);
    if (openCnt >= MAX_OPEN_PER_RECEIVER) return json({ error: 'Max 3 open loans allowed.', code: 'MAX_OPEN_REQUESTS' }, 409);

    const claim = sql.exec(`UPDATE items SET status = 'BORROWED', updated_at = ? WHERE id = ? AND status = 'AVAILABLE'`, now, itemId);
    if (claim.rowsWritten === 0) return json({ error: 'Item is currently in progress.', code: 'ITEM_NOT_AVAILABLE' }, 409);

    const requestId = newId('lreq');
    const pickupDeadline = now + PICKUP_WINDOW_MS;
    try {
      sql.exec(
        `INSERT INTO lend_requests (id, item_id, lender_id, receiver_id, status, receiver_phone, duration_minutes, locked_at, pickup_deadline, extensions_count)
         VALUES (?, ?, ?, ?, 'LOCKED', ?, ?, ?, ?, 0)`,
        requestId, itemId, ownerRow.owner_id, s.user.id, phone, durationMinutes, now, pickupDeadline
      );
    } catch {
      sql.exec(`UPDATE items SET status = 'AVAILABLE', updated_at = ? WHERE id = ? AND status = 'BORROWED'`, Date.now(), itemId);
      return json({ error: 'Item locked by another user.', code: 'ITEM_NOT_AVAILABLE' }, 409);
    }
    sql.exec(
      `INSERT INTO lend_contacts (user_id, phone, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET phone = excluded.phone, updated_at = excluded.updated_at`,
      s.user.id, phone, now
    );
    addEvent(sql, { requestId, itemId, userId: s.user.id, event: 'LOCKED', details: `${firstName(s.user.name)} locked item for ${durationMinutes}m.`, now });
    addAlert(sql, {
      userId: ownerRow.owner_id, requestId, type: 'NEW_LOCK',
      message: `${s.user.name} (${phone}) locked ${ownerRow.item_name} for ${durationMinutes} min.`, dedupeKey: 'locked', now,
    });
    broadcast('wall:refresh', { reason: 'lend:lock', itemId });
    broadcast('lend:update', { reason: 'lock', requestId, itemId });
    const row = getRequestRow(sql, requestId);
    return json({
      serverTime: now, request: formatReq(sql, row, 'receiver'),
      lenderName: ownerRow.lender_name, lenderPhone: ownerRow.owner_phone,
      pickupLocation: ownerRow.pickup_location,
      pickupLat: ownerRow.pickup_lat !== null ? Number(ownerRow.pickup_lat) : null,
      pickupLng: ownerRow.pickup_lng !== null ? Number(ownerRow.pickup_lng) : null,
      pickupDeadline,
    }, 201);
  }

  // Authorized photos: GET /api/lend/photos/:requestId/:kind
  const photoMatch = sub.match(/^\/photos\/([^/]+)\/(pickup|return)$/);
  if (method === 'GET' && photoMatch) {
    const u = await desk.getUserSession(request);
    const a = await desk.getAdminSession(request);
    if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const [, requestId, kind] = photoMatch;
    const reqRow = sql.exec('SELECT lender_id, receiver_id, pickup_photo_key, return_photo_key FROM lend_requests WHERE id = ?', requestId).toArray()[0];
    if (!reqRow) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    const isParty = Boolean(u && (u.user.id === reqRow.lender_id || u.user.id === reqRow.receiver_id));
    if (!isParty && !a) return json({ error: 'Not authorized.', code: 'FORBIDDEN' }, 403);
    const key = kind === 'pickup' ? reqRow.pickup_photo_key : reqRow.return_photo_key;
    if (!key) return json({ error: 'Photo not found.', code: 'PHOTO_NOT_FOUND' }, 404);
    const stored = sql.exec('SELECT content_type, data FROM photos WHERE key = ?', key).toArray()[0];
    if (!stored) return json({ error: 'Photo missing.', code: 'PHOTO_NOT_FOUND' }, 404);
    return new Response(new Uint8Array(stored.data), {
      headers: { 'Content-Type': stored.content_type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600' },
    });
  }

  // POST /api/lend/requests/:id/pickup
  const pickupMatch = sub.match(/^\/requests\/([^/]+)\/pickup$/);
  if (method === 'POST' && pickupMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = pickupMatch[1];
    const existing = getRequestRow(sql, requestId);
    if (!existing) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (existing.receiver_id !== s.user.id) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    if (existing.status === 'EXPIRED' || (existing.status === 'LOCKED' && now > Number(existing.pickup_deadline))) {
      expireOne(sql, existing, now);
      return json({ error: 'Pickup window expired.', code: 'PICKUP_WINDOW_EXPIRED' }, 409);
    }
    if (existing.status !== 'LOCKED') return json({ error: `Invalid status ${existing.status}.`, code: 'INVALID_STATUS' }, 409);
    const form = await request.formData();
    const condition = String(form.get('condition') || '');
    if (!['OK', 'MINOR_ISSUE', 'DAMAGED'].includes(condition)) return json({ error: 'Valid condition required.', code: 'VALIDATION_ERROR' }, 400);
    const photo = await readValidPhoto(form.get('photo'));
    if (!photo || photo.error) return json({ error: photo?.error || 'Photo required.', code: photo?.code || 'PHOTO_REQUIRED' }, 400);
    const key = `lend/pickup/${requestId}/photo`;
    sql.exec(
      `INSERT INTO photos (key, content_type, data, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, created_at = excluded.created_at`,
      key, photo.type, photo.bytes, now
    );
    const ai = await desk.runAiInspection(existing.item_name, photo.bytes, photo.type, null);
    const subAt = Date.now();
    const upd = sql.exec(
      `UPDATE lend_requests SET status='PICKUP_SUBMITTED', pickup_photo_key=?, pickup_condition=?, pickup_ai_status=?, pickup_ai_verdict=?, pickup_submitted_at=?
       WHERE id=? AND status='LOCKED' AND receiver_id=? AND pickup_deadline >= ?`,
      key, condition, ai.aiStatus, ai.verdict ? JSON.stringify(ai.verdict) : null, subAt, requestId, s.user.id, subAt
    );
    if (upd.rowsWritten === 0) {
      sql.exec('DELETE FROM photos WHERE key = ?', key);
      return json({ error: 'Pickup window expired or state changed.', code: 'PICKUP_WINDOW_EXPIRED' }, 409);
    }
    addEvent(sql, { requestId, itemId: existing.item_id, userId: s.user.id, event: 'PICKUP_SUBMITTED', details: `Pickup photo submitted (${condition}).`, now: subAt });
    addAlert(sql, { userId: existing.lender_id, requestId, type: 'PICKUP_SUBMITTED', message: `${firstName(s.user.name)} uploaded a pickup photo for ${existing.item_name}.`, dedupeKey: 'photo', now: subAt });
    broadcast('lend:update', { reason: 'pickup_submitted', requestId });
    return json({ serverTime: subAt, request: formatReq(sql, getRequestRow(sql, requestId), 'receiver') });
  }

  // POST /api/lend/requests/:id/confirm-handover
  const chMatch = sub.match(/^\/requests\/([^/]+)\/confirm-handover$/);
  if (method === 'POST' && chMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = chMatch[1];
    const existing = getRequestRow(sql, requestId);
    if (!existing) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (existing.lender_id !== s.user.id) return json({ error: 'Only the lender can confirm handover.', code: 'FORBIDDEN' }, 403);
    if (existing.status === 'LOCKED') return json({ error: 'Waiting for pickup photo first.', code: 'PHOTO_REQUIRED_FIRST' }, 409);
    if (existing.status !== 'PICKUP_SUBMITTED') return json({ error: `Invalid status ${existing.status}.`, code: 'INVALID_STATUS' }, 409);
    const dueAt = now + Number(existing.duration_minutes) * 60 * 1000;
    const upd = sql.exec(`UPDATE lend_requests SET status='LENT', lent_started_at=?, due_at=? WHERE id=? AND status='PICKUP_SUBMITTED' AND lender_id=?`, now, dueAt, requestId, s.user.id);
    if (upd.rowsWritten === 0) return json({ error: 'Already confirmed or cancelled.', code: 'INVALID_STATUS' }, 409);
    addEvent(sql, { requestId, itemId: existing.item_id, userId: s.user.id, event: 'HANDOVER_CONFIRMED', details: `Handover confirmed. Due ${formatClockHHMM(dueAt)}.`, now });
    addAlert(sql, { userId: existing.receiver_id, requestId, type: 'HANDOVER_CONFIRMED', message: `Handover confirmed for ${existing.item_name}.`, dedupeKey: 'confirmed', now });
    broadcast('lend:update', { reason: 'handover_confirmed', requestId });
    return json({ serverTime: now, request: formatReq(sql, getRequestRow(sql, requestId), 'lender') });
  }

  // POST /api/lend/requests/:id/cancel
  const cancelMatch = sub.match(/^\/requests\/([^/]+)\/cancel$/);
  if (method === 'POST' && cancelMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = cancelMatch[1];
    const existing = getRequestRow(sql, requestId);
    if (!existing) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    const isLender = existing.lender_id === s.user.id;
    const isReceiver = existing.receiver_id === s.user.id;
    if (!isLender && !isReceiver) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    const upd = sql.exec(`UPDATE lend_requests SET status='CANCELLED' WHERE id=? AND status IN ('LOCKED','PICKUP_SUBMITTED')`, requestId);
    if (upd.rowsWritten === 0) return json({ error: 'Cannot cancel after handover confirmation.', code: 'CANNOT_CANCEL' }, 409);
    sql.exec(`UPDATE items SET status='AVAILABLE', updated_at=? WHERE id=? AND status='BORROWED'`, now, existing.item_id);
    const who = isLender ? 'Lender' : 'Receiver';
    addEvent(sql, { requestId, itemId: existing.item_id, userId: s.user.id, event: 'CANCELLED', details: `${who} cancelled.`, now });
    addAlert(sql, { userId: isLender ? existing.receiver_id : existing.lender_id, requestId, type: 'CANCELLED', message: `${who} cancelled ${existing.item_name}.`, dedupeKey: 'cancelled', now });
    broadcast('wall:refresh', { reason: 'lend:cancel', itemId: existing.item_id });
    return json({ serverTime: now, request: formatReq(sql, getRequestRow(sql, requestId), isLender ? 'lender' : 'receiver') });
  }

  // POST /api/lend/requests/:id/extensions
  const extCreateMatch = sub.match(/^\/requests\/([^/]+)\/extensions$/);
  if (method === 'POST' && extCreateMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = extCreateMatch[1];
    const existing = getRequestRow(sql, requestId);
    if (!existing) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (existing.receiver_id !== s.user.id) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    if (existing.status !== 'LENT') return json({ error: 'Only allowed while lent.', code: 'INVALID_STATUS' }, 409);
    const body = await request.json().catch(() => ({}));
    const minutes = Math.round(Number(body.minutes || 0));
    const reason = String(body.reason || '').trim().slice(0, 240) || null;
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > MAX_TOTAL_LENT_MINUTES) {
      return json({ error: 'Extension minutes must be 5–4320.', code: 'VALIDATION_ERROR' }, 400);
    }
    if (Number(existing.extensions_count || 0) >= MAX_EXTENSIONS) return json({ error: 'Max 3 extensions reached.', code: 'MAX_EXTENSIONS' }, 409);
    if ((Number(existing.due_at) - Number(existing.lent_started_at)) / 60000 + minutes > MAX_TOTAL_LENT_MINUTES) {
      return json({ error: 'Total lent time capped at 72h.', code: 'MAX_DURATION_EXCEEDED' }, 409);
    }
    const pending = sql.exec(`SELECT id FROM lend_extensions WHERE request_id = ? AND status = 'PENDING' LIMIT 1`, requestId).toArray();
    if (pending.length) return json({ error: 'An extension is already pending.', code: 'EXTENSION_PENDING' }, 409);
    const extId = newId('lext');
    try {
      sql.exec(`INSERT INTO lend_extensions (id, request_id, minutes, reason, status, requested_at) VALUES (?, ?, ?, ?, 'PENDING', ?)`, extId, requestId, minutes, reason, now);
    } catch {
      return json({ error: 'An extension is already pending.', code: 'EXTENSION_PENDING' }, 409);
    }
    addEvent(sql, { requestId, itemId: existing.item_id, userId: s.user.id, event: 'EXTENSION_REQUESTED', details: `Requested +${minutes}m.`, now });
    addAlert(sql, { userId: existing.lender_id, requestId, type: 'EXTENSION_REQUESTED', message: `${firstName(s.user.name)} asked for +${minutes}m.`, dedupeKey: extId, now });
    broadcast('lend:update', { reason: 'extension_requested', requestId });
    return json({ serverTime: now, extension: { id: extId, requestId, minutes, reason, status: 'PENDING', requestedAt: now } }, 201);
  }

  // POST /api/lend/extensions/:id/approve|decline
  const extActMatch = sub.match(/^\/extensions\/([^/]+)\/(approve|decline)$/);
  if (method === 'POST' && extActMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const [, extId, act] = extActMatch;
    const ext = sql.exec('SELECT * FROM lend_extensions WHERE id = ?', extId).toArray()[0];
    if (!ext) return json({ error: 'Extension not found.', code: 'EXTENSION_NOT_FOUND' }, 404);
    const reqRow = getRequestRow(sql, ext.request_id);
    if (!reqRow) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (reqRow.lender_id !== s.user.id) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    const nextStatus = act === 'approve' ? 'APPROVED' : 'DECLINED';
    const upd = sql.exec(`UPDATE lend_extensions SET status=?, decided_at=? WHERE id=? AND status='PENDING'`, nextStatus, now, extId);
    if (upd.rowsWritten === 0) return json({ error: 'Extension already decided.', code: 'EXTENSION_ALREADY_DECIDED' }, 409);
    if (act === 'approve') {
      const addMs = Number(ext.minutes) * 60000;
      const rUpd = sql.exec(
        `UPDATE lend_requests SET due_at = due_at + ?, extensions_count = extensions_count + 1
         WHERE id = ? AND status = 'LENT' AND extensions_count < ? AND ((due_at + ? - lent_started_at) <= ?)`,
        addMs, reqRow.id, MAX_EXTENSIONS, addMs, MAX_TOTAL_LENT_MINUTES * 60000
      );
      if (rUpd.rowsWritten === 0) {
        sql.exec(`UPDATE lend_extensions SET status='DECLINED', decided_at=? WHERE id=?`, now, extId);
        return json({ error: 'Cannot approve extension.', code: 'MAX_DURATION_EXCEEDED' }, 409);
      }
    }
    addEvent(sql, { requestId: reqRow.id, itemId: reqRow.item_id, userId: s.user.id, event: act === 'approve' ? 'EXTENSION_APPROVED' : 'EXTENSION_DECLINED', details: `${nextStatus} +${ext.minutes}m.`, now });
    addAlert(sql, { userId: reqRow.receiver_id, requestId: reqRow.id, type: act === 'approve' ? 'EXTENSION_APPROVED' : 'EXTENSION_DECLINED', message: `Extension ${nextStatus.toLowerCase()} (+${ext.minutes}m).`, dedupeKey: extId, now });
    broadcast('lend:update', { reason: `extension_${act}`, requestId: reqRow.id });
    return json({ serverTime: now, extension: { id: extId, status: nextStatus, decidedAt: now }, request: formatReq(sql, getRequestRow(sql, reqRow.id), 'lender') });
  }

  // POST & GET /api/lend/requests/:id/location
  const locMatch = sub.match(/^\/requests\/([^/]+)\/location$/);
  if (locMatch && method === 'POST') {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = locMatch[1];
    const reqRow = sql.exec('SELECT id, receiver_id, status FROM lend_requests WHERE id = ?', requestId).toArray()[0];
    if (!reqRow) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (reqRow.receiver_id !== s.user.id) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    if (reqRow.status !== 'LENT' && reqRow.status !== 'RETURN_PENDING') return json({ error: 'Location sharing not active.', code: 'LOCATION_NOT_ACTIVE' }, 409);
    const body = await request.json().catch(() => ({}));
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    const accuracy = body.accuracy !== undefined && body.accuracy !== null ? Number(body.accuracy) : null;
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return json({ error: 'Valid coordinates required.', code: 'VALIDATION_ERROR' }, 400);
    }
    const last = sql.exec('SELECT recorded_at FROM lend_locations WHERE request_id = ? ORDER BY recorded_at DESC LIMIT 1', requestId).toArray()[0];
    if (last && now - Number(last.recorded_at) < LOCATION_MIN_INTERVAL_MS) {
      return json({ error: 'Location rate limit: max 1 update per 20s.', code: 'RATE_LIMITED' }, 429);
    }
    const locId = newId('lloc');
    sql.exec('INSERT INTO lend_locations (id, request_id, lat, lng, accuracy, recorded_at) VALUES (?, ?, ?, ?, ?, ?)', locId, requestId, lat, lng, accuracy, now);
    sql.exec(
      `DELETE FROM lend_locations WHERE request_id = ? AND id NOT IN (SELECT id FROM lend_locations WHERE request_id = ? ORDER BY recorded_at DESC LIMIT ?)`,
      requestId, requestId, LOCATION_KEEP_COUNT
    );
    return json({ ok: true, id: locId, recordedAt: now }, 201);
  }
  if (locMatch && method === 'GET') {
    const u = await desk.getUserSession(request);
    const a = await desk.getAdminSession(request);
    if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = locMatch[1];
    const reqRow = getRequestRow(sql, requestId);
    if (!reqRow) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (!(u && u.user.id === reqRow.lender_id) && !a) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    const points = sql.exec('SELECT lat, lng, accuracy, recorded_at FROM lend_locations WHERE request_id = ? ORDER BY recorded_at DESC LIMIT ?', requestId, LOCATION_KEEP_COUNT).toArray();
    const latest = points[0] || null;
    const pLat = reqRow.pickup_lat !== null ? Number(reqRow.pickup_lat) : null;
    const pLng = reqRow.pickup_lng !== null ? Number(reqRow.pickup_lng) : null;
    const dist = latest && pLat !== null && pLng !== null ? haversineMeters(Number(latest.lat), Number(latest.lng), pLat, pLng) : null;
    const activeTracking = reqRow.status === 'LENT' || reqRow.status === 'RETURN_PENDING';
    const refTime = latest ? Number(latest.recorded_at) : Number(reqRow.lent_started_at || 0);
    const unavailable = activeTracking && (!latest || (refTime > 0 && now - refTime > LOCATION_SILENT_MS));
    return json({
      serverTime: now, status: reqRow.status,
      latest: latest ? { lat: Number(latest.lat), lng: Number(latest.lng), accuracy: latest.accuracy !== null ? Number(latest.accuracy) : null, recordedAt: Number(latest.recorded_at) } : null,
      points: points.map((p) => ({ lat: Number(p.lat), lng: Number(p.lng), accuracy: p.accuracy !== null ? Number(p.accuracy) : null, recordedAt: Number(p.recorded_at) })),
      pickup: pLat !== null && pLng !== null ? { lat: pLat, lng: pLng, location: reqRow.pickup_location } : null,
      distanceMeters: dist, nearPickup: dist !== null && dist <= 200,
      unavailable, unavailableSince: unavailable && refTime > 0 ? refTime : null,
      mapsUrl: latest ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latest.lat},${latest.lng}`)}` : null,
    });
  }

  // Return endpoints: return-tick, return-photo, confirm-return
  const tickMatch = sub.match(/^\/requests\/([^/]+)\/return-tick$/);
  if (method === 'POST' && tickMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = tickMatch[1];
    const existing = getRequestRow(sql, requestId);
    if (!existing) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (existing.receiver_id !== s.user.id) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    if (existing.status !== 'LENT' && existing.status !== 'RETURN_PENDING') return json({ error: 'Invalid status.', code: 'INVALID_STATUS' }, 409);
    const first = !existing.receiver_return_ticked_at;
    sql.exec(`UPDATE lend_requests SET status='RETURN_PENDING', receiver_return_ticked_at=COALESCE(receiver_return_ticked_at, ?) WHERE id=? AND status IN ('LENT','RETURN_PENDING') AND receiver_id=?`, now, requestId, s.user.id);
    if (first) {
      addEvent(sql, { requestId, itemId: existing.item_id, userId: s.user.id, event: 'RETURN_TICKED', details: 'Receiver ticked returned.', now });
      addAlert(sql, { userId: existing.lender_id, requestId, type: 'RETURN_TICKED', message: `${firstName(s.user.name)} ticked returned for ${existing.item_name}.`, dedupeKey: 'tick', now });
      broadcast('lend:update', { reason: 'return_tick', requestId });
    }
    return json({ serverTime: now, request: formatReq(sql, getRequestRow(sql, requestId), 'receiver') });
  }

  const rPhotoMatch = sub.match(/^\/requests\/([^/]+)\/return-photo$/);
  if (method === 'POST' && rPhotoMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = rPhotoMatch[1];
    const existing = getRequestRow(sql, requestId);
    if (!existing) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (existing.lender_id !== s.user.id) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    if (existing.status !== 'LENT' && existing.status !== 'RETURN_PENDING') return json({ error: 'Invalid status.', code: 'INVALID_STATUS' }, 409);
    const form = await request.formData();
    const condition = String(form.get('condition') || '');
    const note = String(form.get('note') || '').trim().slice(0, 500) || null;
    if (!['OK', 'MINOR_ISSUE', 'DAMAGED'].includes(condition)) return json({ error: 'Valid condition required.', code: 'VALIDATION_ERROR' }, 400);
    const photo = await readValidPhoto(form.get('photo'));
    if (!photo || photo.error) return json({ error: photo?.error || 'Photo required.', code: photo?.code || 'PHOTO_REQUIRED' }, 400);
    const key = `lend/return/${requestId}/photo`;
    sql.exec(
      `INSERT INTO photos (key, content_type, data, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, created_at = excluded.created_at`,
      key, photo.type, photo.bytes, now
    );
    const ai = await desk.runAiInspection(existing.item_name, photo.bytes, photo.type, note);
    const upd = sql.exec(
      `UPDATE lend_requests SET return_photo_key=?, return_condition=?, return_note=?, return_ai_status=?, return_ai_verdict=? WHERE id=? AND status IN ('LENT','RETURN_PENDING') AND lender_id=?`,
      key, condition, note, ai.aiStatus, ai.verdict ? JSON.stringify(ai.verdict) : null, requestId, s.user.id
    );
    if (upd.rowsWritten === 0) {
      sql.exec('DELETE FROM photos WHERE key = ?', key);
      return json({ error: 'Status changed.', code: 'INVALID_STATUS' }, 409);
    }
    addEvent(sql, { requestId, itemId: existing.item_id, userId: s.user.id, event: 'RETURN_PHOTO', details: `Return photo uploaded (${condition}).`, now });
    addAlert(sql, { userId: existing.receiver_id, requestId, type: 'RETURN_PHOTO', message: `Lender uploaded return photo for ${existing.item_name}.`, dedupeKey: 'photo', now });
    return json({ serverTime: now, request: formatReq(sql, getRequestRow(sql, requestId), 'lender') });
  }

  const crMatch = sub.match(/^\/requests\/([^/]+)\/confirm-return$/);
  if (method === 'POST' && crMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = crMatch[1];
    const existing = getRequestRow(sql, requestId);
    if (!existing) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (existing.lender_id !== s.user.id) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    if (!existing.receiver_return_ticked_at) return json({ error: 'Receiver tick required.', code: 'RECEIVER_TICK_REQUIRED' }, 409);
    if (!existing.return_photo_key) return json({ error: 'Return photo required.', code: 'RETURN_PHOTO_REQUIRED' }, 409);
    if (existing.status !== 'RETURN_PENDING') return json({ error: 'Invalid status.', code: 'INVALID_STATUS' }, 409);
    const wasLate = existing.due_at && now > Number(existing.due_at) ? 1 : 0;
    const verdict = parseJsonSafe(existing.return_ai_verdict);
    let nextStatus = 'AVAILABLE';
    let reason = null;
    let flag = existing.flag || null;
    if (existing.return_condition === 'DAMAGED') {
      nextStatus = 'MAINTENANCE'; reason = existing.return_note || 'Reported damaged'; flag = 'DAMAGED_REPORTED';
    }
    if (verdict?.vision?.damaged === true && Number(verdict.vision.confidence) >= 0.75) {
      nextStatus = 'MAINTENANCE'; reason = reason || `AI check: ${verdict.vision.observation}`; flag = 'AI_DAMAGE';
    } else if (verdict?.note?.severity === 'major') {
      nextStatus = 'MAINTENANCE'; reason = reason || `Note flagged major`; flag = flag || 'NOTE_MAJOR';
    }
    const upd = sql.exec(
      `UPDATE lend_requests SET status='RETURNED', lender_confirmed_at=?, returned_at=?, was_late=?, flag=?
       WHERE id=? AND status='RETURN_PENDING' AND receiver_return_ticked_at IS NOT NULL AND return_photo_key IS NOT NULL AND lender_id=?`,
      now, now, wasLate, flag, requestId, s.user.id
    );
    if (upd.rowsWritten === 0) return json({ error: 'Return conflict.', code: 'RETURN_CONFLICT' }, 409);
    sql.exec(`UPDATE items SET status=?, maintenance_reason=?, updated_at=? WHERE id=? AND status='BORROWED'`, nextStatus, reason, now, existing.item_id);
    sql.exec('DELETE FROM lend_locations WHERE request_id = ?', requestId);
    addEvent(sql, { requestId, itemId: existing.item_id, userId: s.user.id, event: 'RETURN_CONFIRMED', details: 'Return confirmed. Location data deleted.', now });
    addAlert(sql, { userId: existing.receiver_id, requestId, type: 'RETURN_CONFIRMED', message: `Return confirmed for ${existing.item_name}.`, dedupeKey: 'returned', now });
    desk.log(nextStatus === 'MAINTENANCE' ? 'MAINTENANCE' : 'RETURNED', `Peer return confirmed for ${existing.item_name}`, existing.item_id, existing.receiver_id);
    broadcast('wall:refresh', { reason: 'lend:returned', itemId: existing.item_id });
    return json({ serverTime: now, itemStatus: nextStatus, maintenanceReason: reason, request: formatReq(sql, getRequestRow(sql, requestId), 'lender') });
  }

  // POST /api/lend/requests/:id/report-not-returned
  const repMatch = sub.match(/^\/requests\/([^/]+)\/report-not-returned$/);
  if (method === 'POST' && repMatch) {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const requestId = repMatch[1];
    const existing = getRequestRow(sql, requestId);
    if (!existing) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    if (existing.lender_id !== s.user.id) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    if (!['LENT', 'RETURN_PENDING'].includes(existing.status) || !existing.due_at || now <= Number(existing.due_at)) {
      return json({ error: 'Only overdue active loans can be reported.', code: 'NOT_OVERDUE' }, 409);
    }
    sql.exec(`UPDATE lend_requests SET flag='NOT_RETURNED_REPORTED' WHERE id=?`, requestId);
    addEvent(sql, { requestId, itemId: existing.item_id, userId: s.user.id, event: 'REPORTED_NOT_RETURNED', details: 'Flagged for admin review.', now });
    desk.log('FLAGGED', `NOT_RETURNED_REPORTED: ${existing.item_name}`, existing.item_id, existing.receiver_id);
    return json({ serverTime: now, request: formatReq(sql, getRequestRow(sql, requestId), 'lender') });
  }

  // GET /api/lend/lender
  if (method === 'GET' && sub === '/lender') {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const myItems = sql.exec(
      `SELECT i.id, i.name, i.category, i.status, i.maintenance_reason, io.owner_phone, io.pickup_location, io.pickup_lat, io.pickup_lng, io.description, io.created_at,
              (SELECT COUNT(*) FROM lend_requests lr WHERE lr.item_id = i.id AND lr.status IN (${OPEN_SQL_LIST})) AS open_count
       FROM item_owners io JOIN items i ON i.id = io.item_id WHERE io.owner_id = ? ORDER BY io.created_at DESC`,
      s.user.id
    ).toArray();
    const reqs = sql.exec(
      `SELECT lr.*, i.name AS item_name, i.category AS item_category, i.status AS item_status,
              io.pickup_location, io.pickup_lat, io.pickup_lng, io.owner_phone AS lender_phone, lu.name AS lender_name, ru.name AS receiver_name
       FROM lend_requests lr JOIN items i ON i.id = lr.item_id JOIN item_owners io ON io.item_id = lr.item_id
       JOIN users lu ON lu.id = lr.lender_id JOIN users ru ON ru.id = lr.receiver_id
       WHERE lr.lender_id = ? ORDER BY lr.locked_at DESC LIMIT 60`,
      s.user.id
    ).toArray().map((r) => formatReq(sql, r, 'lender'));
    const alerts = sql.exec('SELECT * FROM lend_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 40', s.user.id).toArray();
    const contact = sql.exec('SELECT phone FROM lend_contacts WHERE user_id = ?', s.user.id).toArray()[0];
    return json({
      serverTime: now, contactPhone: contact?.phone || null,
      items: myItems.map((i) => {
        const hasPhoto = sql.exec('SELECT 1 FROM photos WHERE key = ?', `lend/item/${i.id}/photo`).toArray().length > 0;
        return {
          id: i.id, name: i.name, category: i.category, status: i.status, maintenanceReason: i.maintenance_reason || null,
          isWithdrawn: i.status === 'MAINTENANCE' && i.maintenance_reason === WITHDRAWN_REASON,
          hasOpenLoan: Number(i.open_count || 0) > 0, ownerPhone: i.owner_phone, pickupLocation: i.pickup_location,
          pickupLat: i.pickup_lat !== null ? Number(i.pickup_lat) : null, pickupLng: i.pickup_lng !== null ? Number(i.pickup_lng) : null,
          description: i.description || null, hasPhoto, photoUrl: hasPhoto ? `/api/lend/items/${i.id}/photo` : null, createdAt: Number(i.created_at),
        };
      }),
      openRequests: reqs.filter((r) => OPEN_STATUSES.includes(r.status)),
      pastRequests: reqs.filter((r) => !OPEN_STATUSES.includes(r.status)),
      alerts: alerts.map((a) => ({ id: a.id, requestId: a.request_id, type: a.type, message: a.message, createdAt: Number(a.created_at), readAt: a.read_at ? Number(a.read_at) : null })),
      unreadCount: alerts.filter((a) => !a.read_at).length,
    });
  }

  // GET /api/lend/receiver
  if (method === 'GET' && sub === '/receiver') {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const reqs = sql.exec(
      `SELECT lr.*, i.name AS item_name, i.category AS item_category, i.status AS item_status,
              io.pickup_location, io.pickup_lat, io.pickup_lng, io.owner_phone AS lender_phone, lu.name AS lender_name, ru.name AS receiver_name
       FROM lend_requests lr JOIN items i ON i.id = lr.item_id JOIN item_owners io ON io.item_id = lr.item_id
       JOIN users lu ON lu.id = lr.lender_id JOIN users ru ON ru.id = lr.receiver_id
       WHERE lr.receiver_id = ? ORDER BY lr.locked_at DESC LIMIT 60`,
      s.user.id
    ).toArray().map((r) => formatReq(sql, r, 'receiver'));
    const alerts = sql.exec('SELECT * FROM lend_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 40', s.user.id).toArray();
    const contact = sql.exec('SELECT phone FROM lend_contacts WHERE user_id = ?', s.user.id).toArray()[0];
    return json({
      serverTime: now, contactPhone: contact?.phone || null, loopScore: desk.computeLoopScore(s.user.id),
      openRequests: reqs.filter((r) => OPEN_STATUSES.includes(r.status)),
      history: reqs.filter((r) => !OPEN_STATUSES.includes(r.status)),
      alerts: alerts.map((a) => ({ id: a.id, requestId: a.request_id, type: a.type, message: a.message, createdAt: Number(a.created_at), readAt: a.read_at ? Number(a.read_at) : null })),
      unreadCount: alerts.filter((a) => !a.read_at).length,
    });
  }

  // GET /api/lend/requests/:id/timeline
  const tlMatch = sub.match(/^\/requests\/([^/]+)\/timeline$/);
  if (method === 'GET' && tlMatch) {
    const u = await desk.getUserSession(request);
    const a = await desk.getAdminSession(request);
    if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const reqRow = getRequestRow(sql, tlMatch[1]);
    if (!reqRow) return json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    const isLender = Boolean(u && u.user.id === reqRow.lender_id);
    const isReceiver = Boolean(u && u.user.id === reqRow.receiver_id);
    if (!isLender && !isReceiver && !a) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
    const events = sql.exec('SELECT * FROM lend_events WHERE request_id = ? ORDER BY created_at ASC', tlMatch[1]).toArray();
    return json({
      serverTime: now,
      request: formatReq(sql, reqRow, isLender ? 'lender' : isReceiver ? 'receiver' : 'admin'),
      events: events.map((e) => ({ id: e.id, requestId: e.request_id, itemId: e.item_id, userId: e.user_id || null, event: e.event, details: e.details || null, createdAt: Number(e.created_at) })),
    });
  }

  // GET /api/lend/alerts & POST /api/lend/alerts/read
  if (method === 'GET' && sub === '/alerts') {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const alerts = sql.exec('SELECT * FROM lend_alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 50', s.user.id).toArray();
    return json({
      serverTime: now,
      alerts: alerts.map((a) => ({ id: a.id, requestId: a.request_id, type: a.type, message: a.message, createdAt: Number(a.created_at), readAt: a.read_at ? Number(a.read_at) : null })),
      unreadCount: alerts.filter((a) => !a.read_at).length,
    });
  }
  if (method === 'POST' && sub === '/alerts/read') {
    const s = await desk.getUserSession(request);
    if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
    const body = await request.json().catch(() => ({}));
    const ids = Array.isArray(body.alertIds) ? body.alertIds.map(String) : [];
    if (ids.length) {
      for (const id of ids) sql.exec('UPDATE lend_alerts SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL', now, id, s.user.id);
    } else {
      sql.exec('UPDATE lend_alerts SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now, s.user.id);
    }
    return json({ ok: true, readAt: now });
  }

  return json({ error: 'Lending route not found.', code: 'NOT_FOUND' }, 404);
}
