import { DurableObject } from 'cloudflare:workers';
import QRCode from 'qrcode';
import { initLendSchema, lendHousekeeping, handleLendRequest } from './lend.js';

// LENDLOOP — Production Pure-JavaScript Cloudflare Worker + SQLite Durable Object
// Verified Workers AI model IDs & schemas (zero Vite, zero TypeScript, zero mocks):
//   - Vision damage check:    @cf/meta/llama-3.2-11b-vision-instruct  (messages + data URI; auto-handles one-time license prompt)
//   - Note severity JSON:     @cf/meta/llama-3.1-8b-instruct          (native JSON Mode response_format)
//   - Voice transcription:    @cf/openai/whisper-large-v3-turbo       (task: "translate", vad_filter: true -> chained into JSON classifier)
// Edge primitives:
//   - Workers Static Assets   (./dist SPA served from same URL)
//   - SQLite Durable Object   (single-threaded atomic claims + uq_one_active_borrow partial unique index)
//   - WebSocket Hibernation   (/api/ws push to /wall and phones with zero polling & zero idle billing)
//   - Durable Object Alarms   (exact-second per-loan overdue flagging)
//   - WebCrypto SHA-256       (hashes out photo + in photo + real request.cf.colo + cf-ray into receipt digest)

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const USER_COOKIE = 'll_user_session';
const ADMIN_COOKIE = 'll_admin_session';
const PBKDF2_ITERATIONS = 100000;
const USER_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
const LOCKOUT_MAX_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 5 * 60 * 1000;
const MAX_LOAN_MS = 48 * 60 * 60 * 1000;
const MAX_ACTIVE_LOANS = 3;
const HOLD_TTL_MS = 2 * 60 * 1000;
const AI_TIMEOUT_MS = 8000;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

const AI_VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';
const AI_TEXT_MODEL = '@cf/meta/llama-3.1-8b-instruct';
const AI_WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';

const NOTE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    severity: { type: 'string', enum: ['none', 'minor', 'major'] },
    category: { type: 'string', enum: ['cosmetic', 'functional', 'missing_part', 'other'] },
  },
  required: ['severity', 'category'],
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function firstName(fullName) {
  if (!fullName) return 'Borrower';
  return String(fullName).trim().split(/\s+/)[0] || 'Borrower';
}

function bytesToBase64(bytes) {
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function isCrossSiteMutation(request, url) {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) return false;
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin !== url.origin;
  } catch {
    return true;
  }
}

function randomHex(byteLen = 16) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomBase64Url(byteLen = 32) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateCode(length = 6) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

async function sha256Hex(input) {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPin(pin, saltHex = null) {
  const salt = saltHex || randomHex(16);
  const keyMat = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(pin)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: new TextEncoder().encode(salt),
      iterations: PBKDF2_ITERATIONS,
    },
    keyMat,
    256
  );
  const hash = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
  return { hash, salt };
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { map[k] = decodeURIComponent(v); } catch { map[k] = v; }
  }
  return map;
}

function extractToken(request, cookieName) {
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) {
    const t = auth.slice(7).trim();
    if (t) return t;
  }
  return parseCookies(request.headers.get('Cookie'))[cookieName] || null;
}

function sessionCookieHeader(cookieName, token, maxAgeSec) {
  return `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

function clearCookieHeader(cookieName) {
  return `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function parseJsonDefensively(text) {
  if (!text) return null;
  if (typeof text === 'object') return text;
  const cleaned = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const s = cleaned.indexOf('{');
    const e = cleaned.lastIndexOf('}');
    if (s !== -1 && e > s) {
      try { return JSON.parse(cleaned.slice(s, e + 1)); } catch { return null; }
    }
    return null;
  }
}

function readEdgeProof(request) {
  return {
    edgeColo: request.headers.get('X-Edge-Colo') || request.cf?.colo || null,
    cfRay: request.headers.get('X-Edge-Ray') || request.headers.get('cf-ray') || null,
  };
}

function formatPricingFields(r) {
  return {
    pricingMode: r.pricing_mode === 'PAID' ? 'PAID' : 'FREE',
    priceAmount: r.pricing_mode === 'PAID' ? Number(r.price_amount || 0) : 0,
    priceDurationHours: r.pricing_mode === 'PAID' && r.price_duration_hours ? Number(r.price_duration_hours) : null,
    isPeerItem: Boolean(r.owner_user_id),
    ownerFirstName: r.owner_name ? firstName(r.owner_name) : null,
  };
}

function computeEstimatedFee(item, durationMs) {
  if (!item || item.pricing_mode !== 'PAID') return 0;
  const rate = Number(item.price_amount || 0);
  const unitHours = Number(item.price_duration_hours || 0);
  if (rate <= 0 || unitHours <= 0 || durationMs <= 0) return 0;
  return Math.max(1, Math.ceil((durationMs / (60 * 60 * 1000)) / unitHours)) * Math.round(rate);
}

function publicHoldFields(r, now) {
  const isHeld = r.status === 'AVAILABLE' && Boolean(r.hold_expires_at) && Number(r.hold_expires_at) > now;
  return {
    isHeld,
    holdExpiresAt: isHeld ? Number(r.hold_expires_at) : null,
    holderFirstName: isHeld ? firstName(r.hold_user_name) : null,
  };
}

async function generateQrSvg(itemUrl) {
  return QRCode.toString(itemUrl, {
    type: 'svg',
    width: 512,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#171717', light: '#FFFFFF' },
  });
}

function svgToDataUrl(svgString) {
  const bytes = new TextEncoder().encode(svgString);
  return `data:image/svg+xml;base64,${bytesToBase64(bytes)}`;
}

export class DeskRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.initSchema();
  }

  initSchema() {
    this.sql.exec(`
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
        status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','BORROWED','MAINTENANCE')),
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
        out_photo_hash TEXT,
        in_photo_hash TEXT,
        receipt_hash TEXT,
        edge_colo TEXT,
        cf_ray TEXT,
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

      CREATE TABLE IF NOT EXISTS photos (
        key TEXT PRIMARY KEY,
        content_type TEXT NOT NULL,
        data BLOB NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);

    // Zero-downtime column migrations for existing Durable Object SQLite instances
    const ensureColumns = (table, defs) => {
      const existing = new Set(this.sql.exec(`PRAGMA table_info(${table})`).toArray().map((c) => c.name));
      for (const [col, sqlType] of defs) {
        if (!existing.has(col)) {
          this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${sqlType}`);
        }
      }
    };
    ensureColumns('items', [
      ['owner_user_id', 'TEXT'],
      ['owner_name', 'TEXT'],
      ['owner_email', 'TEXT'],
      ['owner_phone', 'TEXT'],
      ['pricing_mode', "TEXT NOT NULL DEFAULT 'FREE'"],
      ['price_amount', 'INTEGER NOT NULL DEFAULT 0'],
      ['price_duration_hours', 'REAL'],
      ['qr_data_url', 'TEXT'],
      ['hold_user_id', 'TEXT'],
      ['hold_user_name', 'TEXT'],
      ['hold_expires_at', 'INTEGER'],
    ]);
    ensureColumns('borrow_records', [
      ['out_photo_hash', 'TEXT'],
      ['in_photo_hash', 'TEXT'],
      ['receipt_hash', 'TEXT'],
      ['edge_colo', 'TEXT'],
      ['cf_ray', 'TEXT'],
      ['estimated_fee', 'INTEGER NOT NULL DEFAULT 0'],
      ['handover_confirmed_at', 'INTEGER'],
      ['handover_confirmed_by', 'TEXT'],
      ['return_requested_at', 'INTEGER'],
      ['return_confirmed_at', 'INTEGER'],
      ['return_confirmed_by', 'TEXT'],
      ['return_rejected_reason', 'TEXT'],
    ]);

    // Seed real equipment items only (zero fake borrowers or fake loans)
    const count = this.sql.exec('SELECT COUNT(*) AS cnt FROM items').one().cnt;
    if (Number(count) === 0) {
      const now = Date.now();
      const items = [
        ['CHR65W', '65W USB-C GaN Charger', 'Charger', 'Helpdesk Table A'],
        ['PWB20K', '20,000mAh Power Bank', 'Power', 'Helpdesk Table A'],
        ['HDM4KA', 'USB-C to HDMI 4K Adapter', 'Adapter', 'Helpdesk Table A'],
        ['MSE01B', 'Wireless Silent Mouse', 'Peripheral', 'Helpdesk Table B'],
        ['EXT6SK', '6-Socket Extension Board', 'Power', 'Helpdesk Table B'],
        ['HUB7IN', '7-in-1 USB-C Hub', 'Adapter', 'Helpdesk Table A'],
        ['CBL2MB', '2m Braided USB-C Cable', 'Cable', 'Helpdesk Table A'],
        ['STDALU', 'Folding Aluminum Laptop Stand', 'Accessory', 'Helpdesk Table B'],
      ];
      for (const [id, name, category, location] of items) {
        this.sql.exec(
          `INSERT INTO items (id, name, category, location, status, maintenance_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?)`,
          id, name, category, location, now, now
        );
      }
    }
    initLendSchema(this.sql);
  }

  log(action, details, itemId = null, userId = null) {
    const id = `log_${Date.now()}_${randomHex(4)}`;
    this.sql.exec(
      `INSERT INTO activity_logs (id, item_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id, itemId, userId, action, details, Date.now()
    );
  }

  broadcast(type, payload = {}) {
    const msg = JSON.stringify({ type, ...payload, ts: Date.now() });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(msg); } catch { /* ignore stale socket */ }
    }
  }

  processExpiredHolds(now = Date.now()) {
    const expired = this.sql.exec(
      `SELECT id FROM items WHERE hold_expires_at IS NOT NULL AND hold_expires_at <= ?`,
      now
    ).toArray();
    if (!expired.length) return 0;
    let cleared = 0;
    for (const row of expired) {
      const r = this.sql.exec(
        `UPDATE items
         SET hold_user_id = NULL, hold_user_name = NULL, hold_expires_at = NULL, updated_at = ?
         WHERE id = ? AND hold_expires_at IS NOT NULL AND hold_expires_at <= ?`,
        now, row.id, now
      );
      if (r.rowsWritten > 0) {
        cleared += 1;
        this.broadcast('hold:released', { itemId: row.id, reason: 'expired' });
      }
    }
    if (cleared > 0) this.broadcast('wall:refresh', { reason: 'hold:expired' });
    return cleared;
  }

  async scheduleNextAlarm() {
    const now = Date.now();
    const loanRow = this.sql.exec(
      `SELECT MIN(expected_return_at) AS next_due FROM borrow_records WHERE status = 'ACTIVE' AND overdue_flagged_at IS NULL`
    ).one();
    const holdRow = this.sql.exec(
      `SELECT MIN(hold_expires_at) AS next_hold FROM items WHERE status = 'AVAILABLE' AND hold_expires_at IS NOT NULL AND hold_expires_at > ?`,
      now
    ).one();
    const candidates = [loanRow?.next_due, holdRow?.next_hold]
      .filter((v) => v !== null && v !== undefined)
      .map(Number)
      .filter((v) => Number.isFinite(v));
    if (candidates.length > 0) {
      await this.ctx.storage.setAlarm(Math.max(now + 100, Math.min(...candidates)));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  async alarm() {
    const now = Date.now();
    this.processExpiredHolds(now);
    const due = this.sql.exec(
      `SELECT br.id, br.item_id, br.borrower_id, i.name AS item_name
       FROM borrow_records br JOIN items i ON i.id = br.item_id
       WHERE br.status = 'ACTIVE' AND br.expected_return_at <= ? AND br.overdue_flagged_at IS NULL`,
      now
    ).toArray();

    for (const r of due) {
      this.sql.exec(
        'UPDATE borrow_records SET overdue_flagged_at = ? WHERE id = ? AND overdue_flagged_at IS NULL',
        now, r.id
      );
      this.log('OVERDUE', `${r.item_name} passed its exact Durable Object alarm`, r.item_id, r.borrower_id);
      this.broadcast('overdue', { itemId: r.item_id, recordId: r.id });
    }
    if (due.length > 0) this.broadcast('wall:refresh', { reason: 'alarm' });
    lendHousekeeping(this.sql, now, (t, p) => this.broadcast(t, p));
    await this.scheduleNextAlarm();
  }

  webSocketMessage(ws, message) {
    if (message === 'ping') ws.send('pong');
  }

  webSocketClose(ws) {
    try { ws.close(1000, 'closed'); } catch { /* noop */ }
  }

  computeLoopScore(userId) {
    const row = this.sql.exec(
      `SELECT COUNT(*) AS n,
         SUM(CASE WHEN was_late = 0 THEN 1 ELSE 0 END) AS on_time,
         SUM(CASE WHEN return_condition = 'OK' AND caused_maintenance = 0 THEN 1 ELSE 0 END) AS clean
       FROM borrow_records WHERE borrower_id = ? AND status = 'RETURNED'`,
      userId
    ).one();
    const n = Number(row?.n || 0);
    if (n === 0) return { score: null, label: 'New', returnedCount: 0, onTimeRate: null, cleanRate: null };
    const ot = Number(row.on_time || 0) / n;
    const cl = Number(row.clean || 0) / n;
    const score = Math.round(70 * ot + 30 * cl);
    return {
      score,
      label: String(score),
      returnedCount: n,
      onTimeRate: Math.round(ot * 100),
      cleanRate: Math.round(cl * 100),
    };
  }

  async getUserSession(request) {
    const raw = extractToken(request, USER_COOKIE);
    if (!raw) return null;
    const th = await sha256Hex(raw);
    const rows = this.sql.exec(
      `SELECT s.expires_at, u.id, u.student_id, u.name
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.kind = 'USER'`,
      th
    ).toArray();
    if (!rows.length || Number(rows[0].expires_at) <= Date.now()) return null;
    return { tokenHash: th, user: { id: rows[0].id, studentId: rows[0].student_id, name: rows[0].name } };
  }

  async getAdminSession(request) {
    const raw = extractToken(request, ADMIN_COOKIE);
    if (!raw) return null;
    const th = await sha256Hex(raw);
    const rows = this.sql.exec(
      `SELECT expires_at FROM sessions WHERE token_hash = ? AND kind = 'ADMIN'`,
      th
    ).toArray();
    if (!rows.length || Number(rows[0].expires_at) <= Date.now()) return null;
    return { tokenHash: th };
  }

  async classifyNoteJson(noteText) {
    const res = await this.env.AI.run(AI_TEXT_MODEL, {
      messages: [
        { role: 'system', content: 'Classify the equipment return note severity and category. Return JSON only.' },
        { role: 'user', content: `Note: "${noteText}"` },
      ],
      response_format: {
        type: 'json_schema',
        schema: NOTE_JSON_SCHEMA,
      },
    });
    const parsed = parseJsonDefensively(res?.response);
    if (!parsed || !['none', 'minor', 'major'].includes(parsed.severity)) {
      throw new Error('Invalid note classification JSON');
    }
    return {
      severity: parsed.severity,
      category: ['cosmetic', 'functional', 'missing_part', 'other'].includes(parsed.category)
        ? parsed.category
        : 'other',
    };
  }

  async inspectVisionPhoto(itemName, photoBytes, mimeType) {
    const dataUri = `data:${mimeType || 'image/jpeg'};base64,${bytesToBase64(photoBytes)}`;
    const payload = {
      messages: [
        {
          role: 'system',
          content: 'You inspect returned shared equipment photos. Respond with valid JSON only, no markdown fences.',
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `The item should be: "${itemName}". Look only at visible damage. Respond JSON only: {"damaged": boolean, "confidence": number 0 to 1, "observation": "at most 15 words", "item_matches": boolean}.`,
            },
            {
              type: 'image_url',
              image_url: { url: dataUri },
            },
          ],
        },
      ],
      max_tokens: 180,
    };

    let res;
    try {
      res = await this.env.AI.run(AI_VISION_MODEL, payload);
    } catch (err) {
      const msg = String(err?.message || '');
      if (msg.toLowerCase().includes('license') || msg.toLowerCase().includes('agree')) {
        // Meta Llama 3.2 Vision requires a one-time license acceptance call per account
        await this.env.AI.run(AI_VISION_MODEL, { prompt: 'agree' });
        res = await this.env.AI.run(AI_VISION_MODEL, payload);
      } else {
        throw err;
      }
    }

    const parsed = parseJsonDefensively(res?.response);
    if (!parsed || typeof parsed.damaged !== 'boolean') {
      throw new Error('Invalid vision response JSON');
    }
    return {
      damaged: parsed.damaged,
      confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0.5)),
      observation: String(parsed.observation || 'Photo inspected').slice(0, 160),
      item_matches: parsed.item_matches !== false,
    };
  }

  async runAiInspection(itemName, photoBytes, mimeType, note) {
    if (!this.env.AI) return { aiStatus: 'FAILED', verdict: { error: 'AI binding missing' } };
    if (!photoBytes && !note) return { aiStatus: 'SKIPPED', verdict: null };

    const work = async () => {
      const [visionRes, noteRes] = await Promise.allSettled([
        photoBytes ? this.inspectVisionPhoto(itemName, photoBytes, mimeType) : Promise.resolve(null),
        note ? this.classifyNoteJson(note) : Promise.resolve(null),
      ]);

      const vision = visionRes.status === 'fulfilled' ? visionRes.value : null;
      const noteCheck = noteRes.status === 'fulfilled' ? noteRes.value : null;
      const errors = [];
      if (visionRes.status === 'rejected') errors.push(`vision: ${visionRes.reason?.message || 'failed'}`);
      if (noteRes.status === 'rejected') errors.push(`note: ${noteRes.reason?.message || 'failed'}`);

      if (!vision && !noteCheck) {
        return { aiStatus: 'FAILED', verdict: { error: errors.join('; ') || 'AI failed' } };
      }
      return {
        aiStatus: 'DONE',
        verdict: {
          models: { vision: AI_VISION_MODEL, text: AI_TEXT_MODEL },
          vision,
          note: noteCheck,
          checkedAt: Date.now(),
          partialErrors: errors.length ? errors : undefined,
        },
      };
    };

    try {
      return await Promise.race([
        work(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('AI timeout (8s)')), AI_TIMEOUT_MS)),
      ]);
    } catch (err) {
      return { aiStatus: 'FAILED', verdict: { error: err?.message || 'timeout' } };
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();
    const requirePhotos = String(this.env.REQUIRE_PHOTOS ?? 'true').toLowerCase() !== 'false';
    const edge = readEdgeProof(request);

    // WebSocket Hibernation upgrade
    if (pathname === '/api/ws' && request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: 'connected', serverTime: Date.now(), edgeColo: edge.edgeColo }));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (isCrossSiteMutation(request, url)) {
      return json({ error: 'Cross-origin request blocked.', code: 'CSRF_ORIGIN_MISMATCH' }, 403);
    }

    try {
    // Peer-to-peer lending routes (additive)
    if (pathname.startsWith('/api/lend')) {
      return await handleLendRequest(this, request, url);
    }

    // Health (declares liveTransport: 'ws' so React connects straight to DO WebSocket Hibernation)
    if (method === 'GET' && pathname === '/api/health') {
      const count = this.sql.exec('SELECT COUNT(*) AS c FROM items').one().c;
      const nextAlarmAt = await this.ctx.storage.getAlarm();
      return json({
        ok: true,
        service: 'lendloop',
        runtime: 'cloudflare-workers-durable-object-sqlite',
        liveTransport: 'ws',
        edgeColo: edge.edgeColo,
        cfRay: edge.cfRay,
        requirePhotos,
        aiConfigured: Boolean(this.env.AI),
        models: { vision: AI_VISION_MODEL, text: AI_TEXT_MODEL, whisper: AI_WHISPER_MODEL },
        items: Number(count),
        nextAlarmAt: nextAlarmAt ? Number(nextAlarmAt) : null,
        timestamp: Date.now(),
      });
    }

    // Public Wall
    if (method === 'GET' && pathname === '/api/public/wall') {
      const now = Date.now();
      const startOfDay = new Date(now);
      startOfDay.setUTCHours(0, 0, 0, 0);
      const rows = this.sql.exec(
        `SELECT i.id, i.name, i.category, i.location, i.status,
                i.owner_user_id, i.owner_name, i.pricing_mode, i.price_amount, i.price_duration_hours,
                i.hold_user_name, i.hold_expires_at,
                br.borrowed_at, br.expected_return_at, u.name AS borrower_name
         FROM items i
         LEFT JOIN borrow_records br ON br.item_id = i.id AND br.status = 'ACTIVE'
         LEFT JOIN users u ON u.id = br.borrower_id
         ORDER BY
           CASE WHEN i.status = 'BORROWED' AND br.expected_return_at < ? THEN 0
                WHEN i.status = 'BORROWED' THEN 1
                WHEN i.status = 'AVAILABLE' AND i.hold_expires_at > ? THEN 2
                WHEN i.status = 'MAINTENANCE' THEN 3
                ELSE 4 END,
           i.name ASC`,
        now, now
      ).toArray();
      const items = rows.map((r) => ({
        id: r.id, name: r.name, category: r.category, location: r.location, status: r.status,
        isOverdue: r.status === 'BORROWED' && r.expected_return_at < now,
        borrowedAt: r.status === 'BORROWED' ? r.borrowed_at : null,
        expectedReturnAt: r.status === 'BORROWED' ? r.expected_return_at : null,
        borrowerFirstName: r.status === 'BORROWED' ? firstName(r.borrower_name) : null,
        ...publicHoldFields(r, now),
        ...formatPricingFields(r),
      }));
      const ret = this.sql.exec(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN was_late = 0 THEN 1 ELSE 0 END) AS ot FROM borrow_records WHERE status = 'RETURNED'`
      ).one();
      const today = this.sql.exec(`SELECT COUNT(*) AS c FROM borrow_records WHERE borrowed_at >= ?`, startOfDay.getTime()).one().c;
      const board = this.sql.exec(
        `SELECT u.name, COUNT(br.id) AS n,
           SUM(CASE WHEN br.was_late = 0 THEN 1 ELSE 0 END) AS ot,
           SUM(CASE WHEN br.return_condition = 'OK' AND br.caused_maintenance = 0 THEN 1 ELSE 0 END) AS cl
         FROM users u JOIN borrow_records br ON br.borrower_id = u.id AND br.status = 'RETURNED'
         GROUP BY u.id HAVING COUNT(br.id) >= 1
         ORDER BY ROUND(70.0 * ot / n + 30.0 * cl / n) DESC LIMIT 5`
      ).toArray();
      return json({
        serverTime: now,
        edgeColo: edge.edgeColo,
        stats: {
          totalItems: items.length,
          available: items.filter((i) => i.status === 'AVAILABLE' && !i.isHeld).length,
          held: items.filter((i) => i.isHeld).length,
          borrowed: items.filter((i) => i.status === 'BORROWED').length,
          overdue: items.filter((i) => i.isOverdue).length,
          maintenance: items.filter((i) => i.status === 'MAINTENANCE').length,
          borrowsToday: Number(today || 0),
          onTimePct: Number(ret.total) > 0 ? Math.round((Number(ret.ot || 0) / Number(ret.total)) * 100) : null,
        },
        items,
        leaderboard: board.map((b) => ({
          firstName: firstName(b.name),
          score: Math.round(70 * (Number(b.ot) / Number(b.n)) + 30 * (Number(b.cl) / Number(b.n))),
          returnedCount: Number(b.n),
        })),
      });
    }

    // Public items list (zero PII — never exposes owner email, phone, or hold_user_id)
    if (method === 'GET' && pathname === '/api/public/items') {
      const now = Date.now();
      const rows = this.sql.exec(
        `SELECT i.id, i.name, i.category, i.location, i.status, i.maintenance_reason,
                i.owner_user_id, i.owner_name, i.pricing_mode, i.price_amount, i.price_duration_hours,
                i.hold_user_name, i.hold_expires_at,
                br.expected_return_at, u.name AS borrower_name
         FROM items i
         LEFT JOIN borrow_records br ON br.item_id = i.id AND br.status = 'ACTIVE'
         LEFT JOIN users u ON u.id = br.borrower_id
         ORDER BY i.created_at DESC, i.name ASC`
      ).toArray();
      return json({
        requirePhotos,
        serverTime: now,
        items: rows.map((r) => ({
          id: r.id, name: r.name, category: r.category, location: r.location, status: r.status,
          maintenanceReason: r.status === 'MAINTENANCE' ? r.maintenance_reason : null,
          expectedReturnAt: r.status === 'BORROWED' ? r.expected_return_at : null,
          borrowerFirstName: r.status === 'BORROWED' ? firstName(r.borrower_name) : null,
          isOverdue: r.status === 'BORROWED' && r.expected_return_at < now,
          ...publicHoldFields(r, now),
          ...formatPricingFields(r),
        })),
      });
    }

    // Backend-generated QR SVG at Cloudflare edge — always encodes the live request origin
    const qrMatch = pathname.match(/^\/api\/items\/([^/]+)\/qr$/);
    if (method === 'GET' && qrMatch) {
      const code = normalizeCode(qrMatch[1]);
      const row = this.sql.exec('SELECT id FROM items WHERE id = ?', code).toArray()[0];
      if (!row) return json({ error: `Item ${code} not found.`, code: 'ITEM_NOT_FOUND' }, 404);
      const itemUrl = `${url.origin}/item/${code}`;
      const svg = await generateQrSvg(itemUrl);
      const svgBytes = new TextEncoder().encode(svg);
      const headers = {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Vary': 'Host, X-Forwarded-Host, X-Forwarded-Proto',
        'Cache-Control': 'public, max-age=300',
      };
      if (url.searchParams.get('download') === '1') {
        headers['Content-Disposition'] = `attachment; filename="lendloop-${code}.svg"`;
      }
      return new Response(svgBytes, { headers });
    }

    // BookMyShow-style temporary seat-booking hold lock
    const holdMatch = pathname.match(/^\/api\/items\/([^/]+)\/hold$/);
    if (method === 'POST' && holdMatch) {
      const s = await this.getUserSession(request);
      if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const code = normalizeCode(holdMatch[1]);
      if (!code) return json({ error: 'Invalid item code.', code: 'INVALID_CODE' }, 400);
      const item = this.sql.exec(
        'SELECT id, name, status, maintenance_reason, owner_user_id, hold_user_id, hold_user_name, hold_expires_at FROM items WHERE id = ?',
        code
      ).toArray()[0];
      if (!item) return json({ error: `Item code ${code} was not found.`, code: 'ITEM_NOT_FOUND' }, 404);
      if (item.owner_user_id && item.owner_user_id === s.user.id) {
        return json({ error: 'You are the lender for this item and cannot borrow your own listing.', code: 'OWNER_CANNOT_BORROW' }, 403);
      }
      const activeCnt = this.sql.exec(
        `SELECT COUNT(*) AS c FROM borrow_records WHERE borrower_id = ? AND status = 'ACTIVE'`,
        s.user.id
      ).one().c;
      if (Number(activeCnt) >= MAX_ACTIVE_LOANS) {
        return json({ error: 'You already have 3 active loans. Return one before holding another item.', code: 'MAX_ACTIVE_LOANS' }, 409);
      }
      const now = Date.now();
      const expiresAt = now + HOLD_TTL_MS;
      const result = this.sql.exec(
        `UPDATE items
         SET hold_user_id = ?, hold_user_name = ?, hold_expires_at = ?, updated_at = ?
         WHERE id = ?
           AND status = 'AVAILABLE'
           AND (hold_expires_at IS NULL OR hold_expires_at <= ? OR hold_user_id = ?)`,
        s.user.id, s.user.name, expiresAt, now, code, now, s.user.id
      );
      if (result.rowsWritten === 0) {
        const current = this.sql.exec(
          'SELECT status, maintenance_reason, hold_user_id, hold_user_name, hold_expires_at FROM items WHERE id = ?',
          code
        ).toArray()[0];
        if (current?.status === 'AVAILABLE' && current.hold_expires_at && Number(current.hold_expires_at) > now) {
          return json({
            error: `This item is temporarily locked by ${firstName(current.hold_user_name)} while they finish checkout.`,
            code: 'ITEM_HELD',
            hold: {
              holderFirstName: firstName(current.hold_user_name),
              holdExpiresAt: Number(current.hold_expires_at),
              isMine: false,
            },
          }, 409);
        }
        return json({
          error: current?.status === 'MAINTENANCE'
            ? 'This item is currently being checked for maintenance.'
            : 'This item is currently borrowed.',
          code: 'ITEM_NOT_AVAILABLE',
        }, 409);
      }
      await this.scheduleNextAlarm();
      const holderFirst = firstName(s.user.name);
      this.broadcast('hold:acquired', { itemId: code, holdExpiresAt: expiresAt, holderFirstName: holderFirst });
      this.broadcast('wall:refresh', { reason: 'hold:acquired', itemId: code });
      return json({
        hold: { itemId: code, holderFirstName: holderFirst, holdExpiresAt: expiresAt, isMine: true, ttlMs: HOLD_TTL_MS },
      });
    }

    if (method === 'DELETE' && holdMatch) {
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const code = normalizeCode(holdMatch[1]);
      if (!code) return json({ error: 'Invalid item code.', code: 'INVALID_CODE' }, 400);
      const item = this.sql.exec('SELECT id, hold_user_id, hold_expires_at FROM items WHERE id = ?', code).toArray()[0];
      if (!item) return json({ error: `Item code ${code} was not found.`, code: 'ITEM_NOT_FOUND' }, 404);
      const now = Date.now();
      let released = false;
      if (a) {
        const r = this.sql.exec(
          'UPDATE items SET hold_user_id = NULL, hold_user_name = NULL, hold_expires_at = NULL, updated_at = ? WHERE id = ? AND hold_expires_at IS NOT NULL',
          now, code
        );
        released = r.rowsWritten > 0;
      } else {
        const r = this.sql.exec(
          'UPDATE items SET hold_user_id = NULL, hold_user_name = NULL, hold_expires_at = NULL, updated_at = ? WHERE id = ? AND hold_user_id = ? AND hold_expires_at > ?',
          now, code, u.user.id, now
        );
        released = r.rowsWritten > 0;
        if (!released) {
          const current = this.sql.exec('SELECT hold_user_id, hold_expires_at FROM items WHERE id = ?', code).toArray()[0];
          if (current?.hold_expires_at && Number(current.hold_expires_at) > now && current.hold_user_id !== u.user.id) {
            return json({ error: 'Only the borrower holding this item can release the lock.', code: 'NOT_HOLDER' }, 409);
          }
        }
      }
      if (released) {
        await this.scheduleNextAlarm();
        this.broadcast('hold:released', { itemId: code });
        this.broadcast('wall:refresh', { reason: 'hold:released', itemId: code });
      }
      return json({ ok: true, released });
    }

    // Single item card
    const itemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
    if (method === 'GET' && itemMatch) {
      const now = Date.now();
      const code = normalizeCode(itemMatch[1]);
      const rows = this.sql.exec(
        `SELECT i.*, br.id AS active_record_id, br.borrower_id, br.borrowed_at, br.expected_return_at, br.estimated_fee,
                br.out_photo_key, br.in_photo_key, br.handover_confirmed_at,
                br.return_requested_at, br.return_confirmed_at, br.return_rejected_reason,
                br.return_condition, br.return_note, br.was_late, br.ai_status, br.ai_verdict, br.flag,
                u.name AS borrower_name
         FROM items i
         LEFT JOIN borrow_records br ON br.item_id = i.id AND br.status = 'ACTIVE'
         LEFT JOIN users u ON u.id = br.borrower_id
         WHERE i.id = ?`,
        code
      ).toArray();
      if (!rows.length) return json({ error: `Item ${code} not found.`, code: 'ITEM_NOT_FOUND' }, 404);
      const r = rows[0];
      const userSession = await this.getUserSession(request);
      const adminSession = await this.getAdminSession(request);
      const isMine = Boolean(userSession && r.borrower_id === userSession.user.id);
      const isOwner = Boolean(userSession && r.owner_user_id && r.owner_user_id === userSession.user.id);
      const hasOwnerContact = Boolean(r.owner_email || r.owner_phone);
      const canSeeContact = Boolean(userSession || adminSession) && hasOwnerContact;
      const isHeld = r.status === 'AVAILABLE' && Boolean(r.hold_expires_at) && Number(r.hold_expires_at) > now;
      const productUrl = `${url.origin}/item/${r.id}`;
      return json({
        requirePhotos,
        serverTime: now,
        item: {
          id: r.id, name: r.name, category: r.category, location: r.location, status: r.status,
          maintenanceReason: r.status === 'MAINTENANCE' ? r.maintenance_reason : null,
          updatedAt: r.updated_at,
          ...formatPricingFields(r),
          isOwner,
          hasOwnerContact,
          ownerContact: canSeeContact ? { name: r.owner_name || firstName(r.owner_name), email: r.owner_email || null, phone: r.owner_phone || null } : null,
          productUrl,
          qrImageUrl: `/api/items/${r.id}/qr`,
          qrDataUrl: r.qr_data_url || null,
          isHeld,
          hold: isHeld
            ? {
                holderFirstName: firstName(r.hold_user_name),
                holdExpiresAt: Number(r.hold_expires_at),
                isMine: Boolean(userSession && r.hold_user_id === userSession.user.id),
                ttlMs: HOLD_TTL_MS,
              }
            : null,
          activeLoan: r.status === 'BORROWED' && r.active_record_id
            ? {
                recordId: isMine || isOwner || adminSession ? r.active_record_id : undefined,
                borrowedAt: r.borrowed_at,
                expectedReturnAt: r.expected_return_at,
                estimatedFee: Number(r.estimated_fee || 0),
                borrowerFirstName: firstName(r.borrower_name),
                isOverdue: r.expected_return_at < now,
                hasOutPhoto: Boolean(r.out_photo_key),
                hasInPhoto: Boolean(r.in_photo_key),
                handoverConfirmed: !r.owner_user_id || Boolean(r.handover_confirmed_at),
                handoverConfirmedAt: r.handover_confirmed_at ? Number(r.handover_confirmed_at) : null,
                needsHandoverApproval: Boolean(r.owner_user_id && !r.handover_confirmed_at),
                needsReturnApproval: Boolean(r.owner_user_id && r.return_requested_at && !r.return_confirmed_at),
                returnRequestedAt: r.return_requested_at ? Number(r.return_requested_at) : null,
                returnRejectedReason: (isMine || isOwner || adminSession) ? (r.return_rejected_reason || null) : null,
                returnCondition: (isMine || isOwner || adminSession) ? (r.return_condition || null) : null,
                returnNote: (isMine || isOwner || adminSession) ? (r.return_note || null) : null,
                wasLate: r.was_late !== null && r.was_late !== undefined ? Boolean(r.was_late) : r.expected_return_at < now,
                aiStatus: (isMine || isOwner || adminSession) ? (r.ai_status || null) : null,
                aiVerdict: (isMine || isOwner || adminSession) && r.ai_verdict ? JSON.parse(r.ai_verdict) : null,
                flag: (isMine || isOwner || adminSession) ? (r.flag || null) : null,
                isOwner,
                isMine,
                canReturn: isMine || Boolean(adminSession),
              }
            : null,
        },
      });
    }

    // Student peer item registration (generates QR SVG at edge immediately)
    if (method === 'POST' && pathname === '/api/items') {
      const s = await this.getUserSession(request);
      if (!s) return json({ error: 'Sign in required to list a device.', code: 'UNAUTHENTICATED' }, 401);
      const body = await request.json().catch(() => ({}));
      const name = String(body.name || '').trim();
      const category = String(body.category || '').trim();
      const location = String(body.location || '').trim();
      const ownerName = String(body.ownerName || s.user.name).trim();
      const ownerEmail = String(body.ownerEmail || '').trim();
      const ownerPhone = String(body.ownerPhone || '').trim();
      const pricingMode = body.pricingMode === 'PAID' ? 'PAID' : 'FREE';
      if (name.length < 2 || category.length < 2 || location.length < 2) {
        return json({ error: 'Name, category, and pickup location required.', code: 'VALIDATION_ERROR' }, 400);
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) {
        return json({ error: 'Enter a valid email address.', code: 'VALIDATION_ERROR' }, 400);
      }
      if (!/^[+\d\s()-]{7,20}$/.test(ownerPhone)) {
        return json({ error: 'Enter a valid contact number.', code: 'VALIDATION_ERROR' }, 400);
      }
      let priceAmount = 0;
      let priceDurationHours = null;
      if (pricingMode === 'PAID') {
        priceAmount = Math.round(Number(body.priceAmount || 0));
        priceDurationHours = Number(body.priceDurationHours || 0);
        if (priceAmount < 1 || priceAmount > 5000 || !Number.isFinite(priceDurationHours) || priceDurationHours < 0.5 || priceDurationHours > 48) {
          return json({ error: 'Paid price must be ₹1–₹5,000 for 0.5–48 hours.', code: 'INVALID_PRICE' }, 400);
        }
      }
      const customCode = body.id ? normalizeCode(body.id) : '';
      let code = '';
      if (customCode) {
        if (customCode.length < 3 || customCode.length > 10) {
          return json({ error: 'Item code must be 3–10 letters or numbers.', code: 'VALIDATION_ERROR' }, 400);
        }
        const exists = this.sql.exec('SELECT 1 FROM items WHERE id = ?', customCode).toArray();
        if (exists.length) {
          return json({ error: `Item code ${customCode} is already in use.`, code: 'DUPLICATE_CODE' }, 409);
        }
        code = customCode;
      } else {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const candidate = generateCode(6);
          const exists = this.sql.exec('SELECT 1 FROM items WHERE id = ?', candidate).toArray();
          if (!exists.length) {
            code = candidate;
            break;
          }
        }
        if (!code) {
          return json({ error: 'Could not allocate a unique item code. Please try again.', code: 'CODE_EXHAUSTED' }, 503);
        }
      }

      const itemUrl = `${url.origin}/item/${code}`;
      const qrDataUrl = svgToDataUrl(await generateQrSvg(itemUrl));
      const now = Date.now();
      try {
        this.sql.exec(
          `INSERT INTO items (
             id, name, category, location, status, maintenance_reason,
             owner_user_id, owner_name, owner_email, owner_phone,
             pricing_mode, price_amount, price_duration_hours, qr_data_url,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          code, name, category, location, s.user.id, ownerName, ownerEmail, ownerPhone,
          pricingMode, priceAmount, priceDurationHours, qrDataUrl, now, now
        );
      } catch (err) {
        if (String(err?.message || '').toUpperCase().includes('UNIQUE')) {
          return json({ error: `Item code ${code} is already in use.`, code: 'DUPLICATE_CODE' }, 409);
        }
        throw err;
      }
      this.log('REGISTERED', `${firstName(ownerName)} listed ${name}`, code, s.user.id);
      this.broadcast('wall:refresh', { reason: 'item:add', itemId: code });
      return json({
        item: {
          id: code, name, category, location, status: 'AVAILABLE',
          pricingMode, priceAmount, priceDurationHours, isPeerItem: true,
          ownerFirstName: firstName(ownerName), ownerName, ownerEmail, ownerPhone,
          productUrl: itemUrl, qrImageUrl: `/api/items/${code}/qr`, qrDataUrl, createdAt: now,
        },
        qrCode: {
          format: 'svg', url: itemUrl, imageUrl: `/api/items/${code}/qr`,
          downloadUrl: `/api/items/${code}/qr?download=1`, dataUrl: qrDataUrl,
        },
      }, 201);
    }

    // Identify (register/login + PBKDF2-SHA256 + lockout)
    if (method === 'POST' && pathname === '/api/auth/identify') {
      const body = await request.json().catch(() => ({}));
      const studentId = String(body.studentId || '').trim().toUpperCase();
      const pin = String(body.pin || '');
      if (studentId.length < 2 || !/^\d{4}$/.test(pin)) {
        return json({ error: 'Student ID and 4-digit PIN required.', code: 'VALIDATION_ERROR' }, 400);
      }
      const now = Date.now();
      const existing = this.sql.exec('SELECT * FROM users WHERE student_id = ?', studentId).toArray();
      if (!existing.length) {
        const name = String(body.name || '').trim();
        if (!name) return json({ error: 'Enter your name to register.', code: 'NAME_REQUIRED' }, 400);
        const { hash, salt } = await hashPin(pin);
        const userId = `usr_${now}_${randomHex(4)}`;
        this.sql.exec(
          `INSERT INTO users (id, student_id, name, pin_hash, pin_salt, failed_attempts, locked_until, created_at)
           VALUES (?, ?, ?, ?, ?, 0, NULL, ?)`,
          userId, studentId, name, hash, salt, now
        );
        const token = randomBase64Url(32);
        this.sql.exec('INSERT INTO sessions (token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)',
          await sha256Hex(token), userId, 'USER', now + USER_SESSION_MS);
        return json(
          { isNew: true, token, user: { id: userId, studentId, name, firstName: firstName(name) }, loopScore: this.computeLoopScore(userId) },
          201,
          { 'Set-Cookie': sessionCookieHeader(USER_COOKIE, token, USER_SESSION_MS / 1000) }
        );
      }
      const u = existing[0];
      if (u.locked_until && Number(u.locked_until) > now) {
        return json({ error: 'Too many wrong PIN attempts. Try again later.', code: 'ACCOUNT_LOCKED' }, 429);
      }
      const { hash } = await hashPin(pin, u.pin_salt);
      if (!timingSafeEqualHex(hash, u.pin_hash)) {
        const attempts = Number(u.failed_attempts || 0) + 1;
        if (attempts >= LOCKOUT_MAX_ATTEMPTS) {
          this.sql.exec('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?', attempts, now + LOCKOUT_DURATION_MS, u.id);
          return json({ error: 'Account locked for 5 minutes.', code: 'ACCOUNT_LOCKED' }, 429);
        }
        this.sql.exec('UPDATE users SET failed_attempts = ? WHERE id = ?', attempts, u.id);
        return json({ error: 'Wrong student ID or PIN.', code: 'INVALID_CREDENTIALS' }, 401);
      }
      this.sql.exec('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', u.id);
      const token = randomBase64Url(32);
      this.sql.exec('INSERT INTO sessions (token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)',
        await sha256Hex(token), u.id, 'USER', now + USER_SESSION_MS);
      return json(
        { isNew: false, token, user: { id: u.id, studentId: u.student_id, name: u.name, firstName: firstName(u.name) }, loopScore: this.computeLoopScore(u.id) },
        200,
        { 'Set-Cookie': sessionCookieHeader(USER_COOKIE, token, USER_SESSION_MS / 1000) }
      );
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const s = await this.getUserSession(request);
      if (s) this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', s.tokenHash);
      return json({ ok: true }, 200, { 'Set-Cookie': clearCookieHeader(USER_COOKIE) });
    }

    if (method === 'GET' && pathname === '/api/me') {
      const s = await this.getUserSession(request);
      if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const active = this.sql.exec(
        `SELECT br.*, i.name AS item_name, i.category AS item_category, i.location AS item_location,
                i.owner_user_id, i.owner_name
         FROM borrow_records br JOIN items i ON i.id = br.item_id
         WHERE br.borrower_id = ? AND br.status = 'ACTIVE' ORDER BY br.expected_return_at ASC`,
        s.user.id
      ).toArray();
      const lentLoans = this.sql.exec(
        `SELECT br.*, i.name AS item_name, i.category AS item_category, i.location AS item_location,
                u.name AS borrower_name
         FROM borrow_records br
         JOIN items i ON i.id = br.item_id
         JOIN users u ON u.id = br.borrower_id
         WHERE i.owner_user_id = ? AND br.status = 'ACTIVE'
         ORDER BY (CASE WHEN br.return_requested_at IS NOT NULL THEN 0 WHEN br.handover_confirmed_at IS NULL THEN 1 ELSE 2 END) ASC, br.borrowed_at DESC`,
        s.user.id
      ).toArray();
      const history = this.sql.exec(
        `SELECT br.*, i.name AS item_name, i.category AS item_category
         FROM borrow_records br JOIN items i ON i.id = br.item_id
         WHERE br.borrower_id = ? AND br.status = 'RETURNED' ORDER BY br.returned_at DESC LIMIT 30`,
        s.user.id
      ).toArray();
      const listedItems = this.sql.exec(
        `SELECT i.*, (SELECT COUNT(*) FROM borrow_records br WHERE br.item_id = i.id) AS total_loans
         FROM items i WHERE i.owner_user_id = ? ORDER BY i.created_at DESC`,
        s.user.id
      ).toArray();
      const mappedLentLoans = lentLoans.map((r) => ({
        id: r.id, itemId: r.item_id, itemName: r.item_name, itemCategory: r.item_category,
        itemLocation: r.item_location, borrowerFirstName: firstName(r.borrower_name),
        borrowedAt: r.borrowed_at, expectedReturnAt: r.expected_return_at,
        estimatedFee: Number(r.estimated_fee || 0),
        isOverdue: r.expected_return_at < Date.now(),
        hasOutPhoto: Boolean(r.out_photo_key),
        hasInPhoto: Boolean(r.in_photo_key),
        handoverConfirmed: Boolean(r.handover_confirmed_at),
        handoverConfirmedAt: r.handover_confirmed_at ? Number(r.handover_confirmed_at) : null,
        needsHandoverApproval: !r.handover_confirmed_at,
        needsReturnApproval: Boolean(r.return_requested_at && !r.return_confirmed_at),
        returnRequestedAt: r.return_requested_at ? Number(r.return_requested_at) : null,
        returnRejectedReason: r.return_rejected_reason || null,
        returnCondition: r.return_condition || null,
        returnNote: r.return_note || null,
        wasLate: Boolean(r.was_late),
        aiStatus: r.ai_status || null,
        aiVerdict: r.ai_verdict ? JSON.parse(r.ai_verdict) : null,
        flag: r.flag || null,
      }));
      return json({
        user: { ...s.user, firstName: firstName(s.user.name) },
        loopScore: this.computeLoopScore(s.user.id),
        pendingApprovalCount: mappedLentLoans.filter((l) => l.needsHandoverApproval || l.needsReturnApproval).length,
        activeLoans: active.map((r) => ({
          id: r.id, itemId: r.item_id, itemName: r.item_name, itemCategory: r.item_category,
          itemLocation: r.item_location, borrowedAt: r.borrowed_at, expectedReturnAt: r.expected_return_at,
          estimatedFee: Number(r.estimated_fee || 0),
          isOverdue: r.expected_return_at < Date.now(), hasOutPhoto: Boolean(r.out_photo_key),
          hasInPhoto: Boolean(r.in_photo_key),
          ownerFirstName: r.owner_name ? firstName(r.owner_name) : null,
          handoverConfirmed: !r.owner_user_id || Boolean(r.handover_confirmed_at),
          needsHandoverApproval: Boolean(r.owner_user_id && !r.handover_confirmed_at),
          needsReturnApproval: Boolean(r.owner_user_id && r.return_requested_at && !r.return_confirmed_at),
          returnRequestedAt: r.return_requested_at ? Number(r.return_requested_at) : null,
          returnRejectedReason: r.return_rejected_reason || null,
        })),
        lentLoans: mappedLentLoans,
        history: history.map((r) => ({
          id: r.id, itemId: r.item_id, itemName: r.item_name, itemCategory: r.item_category,
          borrowedAt: r.borrowed_at, expectedReturnAt: r.expected_return_at, returnedAt: r.returned_at,
          estimatedFee: Number(r.estimated_fee || 0),
          returnCondition: r.return_condition, returnNote: r.return_note, wasLate: r.was_late === 1,
          flag: r.flag, hasOutPhoto: Boolean(r.out_photo_key), hasInPhoto: Boolean(r.in_photo_key),
          outPhotoHash: r.out_photo_hash, inPhotoHash: r.in_photo_hash, receiptHash: r.receipt_hash,
          edgeColo: r.edge_colo || null, cfRay: r.cf_ray || null,
        })),
        listedItems: listedItems.map((i) => ({
          id: i.id, name: i.name, category: i.category, location: i.location, status: i.status,
          ...formatPricingFields(i), ownerEmail: i.owner_email || null, ownerPhone: i.owner_phone || null,
          totalLoans: Number(i.total_loans || 0), qrImageUrl: `/api/items/${i.id}/qr`, qrDataUrl: i.qr_data_url || null,
          createdAt: i.created_at,
        })),
      });
    }

    // Chained Workers AI pipeline: Whisper Large v3 Turbo (translate EN/HI/BN -> EN) -> Llama 3.1 8B JSON Mode classifier
    if (method === 'POST' && pathname === '/api/return/voice') {
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const form = await request.formData();
      const audio = form.get('audio');
      if (!audio || typeof audio === 'string') return json({ error: 'Audio required.', code: 'AUDIO_REQUIRED' }, 400);
      if (audio.size > MAX_AUDIO_BYTES) {
        return json({ error: 'Voice clip must be under 4 MB.', code: 'AUDIO_TOO_LARGE' }, 400);
      }
      if (!this.env.AI) {
        return json({ error: 'Voice transcription AI binding is not configured.', code: 'AI_UNAVAILABLE' }, 503);
      }
      const bytes = new Uint8Array(await audio.arrayBuffer());

      let whisperRes;
      try {
        whisperRes = await this.env.AI.run(AI_WHISPER_MODEL, {
          audio: [...bytes],
          task: 'translate',
          vad_filter: true,
        });
      } catch (err) {
        return json({ error: `Voice transcription failed: ${err?.message || 'AI error'}`, code: 'AI_ERROR' }, 502);
      }
      const transcript = String(whisperRes?.text || '').trim();
      if (!transcript) return json({ error: 'No speech detected.', code: 'EMPTY_TRANSCRIPT' }, 400);

      let classification = null;
      try {
        classification = await this.classifyNoteJson(transcript);
      } catch {
        // Non-blocking: transcript still fills the note box cleanly
      }
      return json({ transcript, classification, model: AI_WHISPER_MODEL });
    }

    // Atomic Borrow
    if (method === 'POST' && pathname === '/api/borrow') {
      const s = await this.getUserSession(request);
      if (!s) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const form = await request.formData();
      const itemId = normalizeCode(form.get('itemId'));
      const expectedReturnAt = Number(form.get('expectedReturnAt'));
      const now = Date.now();
      if (!itemId || !Number.isFinite(expectedReturnAt) || expectedReturnAt <= now + 15000 || expectedReturnAt > now + MAX_LOAN_MS) {
        return json({ error: 'Valid item code and return time required.', code: 'VALIDATION_ERROR' }, 400);
      }
      const activeCnt = this.sql.exec(`SELECT COUNT(*) AS c FROM borrow_records WHERE borrower_id = ? AND status = 'ACTIVE'`, s.user.id).one().c;
      if (Number(activeCnt) >= MAX_ACTIVE_LOANS) {
        return json({ error: 'Maximum 3 active loans allowed.', code: 'MAX_ACTIVE_LOANS' }, 409);
      }
      const item = this.sql.exec('SELECT * FROM items WHERE id = ?', itemId).toArray()[0];
      if (!item) return json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' }, 404);
      if (item.owner_user_id && item.owner_user_id === s.user.id) {
        return json({ error: 'You are the lender for this item and cannot borrow your own listing.', code: 'OWNER_CANNOT_BORROW' }, 403);
      }

      if (
        item.status === 'AVAILABLE' &&
        item.hold_expires_at &&
        Number(item.hold_expires_at) > now &&
        item.hold_user_id !== s.user.id
      ) {
        return json({
          error: `This item is temporarily locked by ${firstName(item.hold_user_name)} while they finish checkout.`,
          code: 'ITEM_HELD',
          hold: {
            holderFirstName: firstName(item.hold_user_name),
            holdExpiresAt: Number(item.hold_expires_at),
            isMine: false,
          },
        }, 409);
      }

      if (item.status !== 'AVAILABLE') {
        const active = item.status === 'BORROWED'
          ? this.sql.exec(
              `SELECT br.expected_return_at, u.name AS borrower_name
               FROM borrow_records br JOIN users u ON u.id = br.borrower_id
               WHERE br.item_id = ? AND br.status = 'ACTIVE' LIMIT 1`,
              itemId
            ).toArray()[0]
          : null;
        return json({
          error: item.status === 'MAINTENANCE'
            ? 'Item is currently under maintenance inspection.'
            : 'Item is already borrowed by someone else.',
          code: 'ITEM_NOT_AVAILABLE',
          conflict: {
            status: item.status,
            borrowerFirstName: active ? firstName(active.borrower_name) : null,
            expectedReturnAt: active ? active.expected_return_at : null,
            maintenanceReason: item.status === 'MAINTENANCE' ? item.maintenance_reason : null,
          },
        }, 409);
      }

      const photo = form.get('photo');
      let outPhotoKey = null;
      let outPhotoHash = null;
      let photoBytes = null;
      let photoType = 'image/jpeg';
      if (photo && typeof photo !== 'string') {
        if (!ALLOWED_MIME.has(photo.type) || photo.size > MAX_PHOTO_BYTES) {
          return json({ error: 'Photo must be JPEG/PNG/WebP under 3MB.', code: 'INVALID_PHOTO' }, 400);
        }
        photoBytes = new Uint8Array(await photo.arrayBuffer());
        photoType = photo.type;
        outPhotoHash = await sha256Hex(photoBytes);
      }

      const recordId = `loan_${now}_${randomHex(4)}`;
      if (photoBytes) {
        outPhotoKey = `borrow/${recordId}/out.jpg`;
        this.sql.exec('INSERT INTO photos (key, content_type, data, created_at) VALUES (?, ?, ?, ?)',
          outPhotoKey, photoType, photoBytes, now);
      }

      const estimatedFee = computeEstimatedFee(item, expectedReturnAt - now);
      const claim = this.sql.exec(
        `UPDATE items
         SET status = 'BORROWED',
             hold_user_id = NULL,
             hold_user_name = NULL,
             hold_expires_at = NULL,
             updated_at = ?
         WHERE id = ?
           AND status = 'AVAILABLE'
           AND (hold_expires_at IS NULL OR hold_expires_at <= ? OR hold_user_id = ?)`,
        now, itemId, now, s.user.id
      );
      if (claim.rowsWritten === 0) {
        if (outPhotoKey) this.sql.exec('DELETE FROM photos WHERE key = ?', outPhotoKey);
        const current = this.sql.exec('SELECT status, hold_user_id, hold_user_name, hold_expires_at FROM items WHERE id = ?', itemId).toArray()[0];
        if (
          current?.status === 'AVAILABLE' &&
          current.hold_expires_at &&
          Number(current.hold_expires_at) > now &&
          current.hold_user_id !== s.user.id
        ) {
          return json({
            error: `This item is temporarily locked by ${firstName(current.hold_user_name)} while they finish checkout.`,
            code: 'ITEM_HELD',
            hold: {
              holderFirstName: firstName(current.hold_user_name),
              holdExpiresAt: Number(current.hold_expires_at),
              isMine: false,
            },
          }, 409);
        }
        return json({ error: 'Item was just claimed by someone else.', code: 'ITEM_NOT_AVAILABLE' }, 409);
      }
      try {
        this.sql.exec(
          `INSERT INTO borrow_records (id, item_id, borrower_id, borrowed_at, expected_return_at, status, out_photo_key, out_photo_hash, estimated_fee)
           VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
          recordId, itemId, s.user.id, now, expectedReturnAt, outPhotoKey, outPhotoHash, estimatedFee
        );
      } catch (err) {
        // Compensating rollback so item and photo storage never drift out of sync
        this.sql.exec("UPDATE items SET status = 'AVAILABLE', updated_at = ? WHERE id = ?", Date.now(), itemId);
        if (outPhotoKey) this.sql.exec('DELETE FROM photos WHERE key = ?', outPhotoKey);
        if (String(err?.message || '').toUpperCase().includes('UNIQUE')) {
          return json({ error: 'Item is already borrowed.', code: 'ITEM_NOT_AVAILABLE' }, 409);
        }
        throw err;
      }

      this.log('BORROWED', `${firstName(s.user.name)} borrowed ${item.name}${estimatedFee > 0 ? ` (₹${estimatedFee} est.)` : ''}`, itemId, s.user.id);
      await this.scheduleNextAlarm();
      if (item.hold_expires_at && Number(item.hold_expires_at) > now) {
        this.broadcast('hold:released', { itemId });
      }
      this.broadcast('wall:refresh', { reason: 'borrow', itemId });
      return json({
        record: { id: recordId, itemId, itemName: item.name, borrowedAt: now, expectedReturnAt, estimatedFee, status: 'ACTIVE', hasOutPhoto: Boolean(outPhotoKey), outPhotoHash },
      }, 201);
    }

    // Upload pickup condition photo after borrowing (once borrower has the item in hand)
    const outPhotoMatch = pathname.match(/^\/api\/borrow\/([^/]+)\/out-photo$/);
    if (method === 'POST' && outPhotoMatch) {
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const recordId = String(outPhotoMatch[1] || '').trim();
      const form = await request.formData();
      const photo = form.get('photo');
      if (!photo || typeof photo === 'string') {
        return json({ error: 'Please attach a photo of the item.', code: 'PHOTO_REQUIRED' }, 400);
      }
      if (!ALLOWED_MIME.has(photo.type) || photo.size > MAX_PHOTO_BYTES) {
        return json({ error: 'Photo must be JPEG/PNG/WebP under 3MB.', code: 'INVALID_PHOTO' }, 400);
      }
      const rec = this.sql.exec(
        `SELECT br.id, br.item_id, br.borrower_id, br.status, br.out_photo_key, i.name AS item_name
         FROM borrow_records br JOIN items i ON i.id = br.item_id WHERE br.id = ?`,
        recordId
      ).toArray()[0];
      if (!rec) return json({ error: 'Loan not found.', code: 'RECORD_NOT_FOUND' }, 404);
      if (rec.status !== 'ACTIVE') return json({ error: 'This loan is already returned.', code: 'ALREADY_RETURNED' }, 409);
      const isOwner = Boolean(u && u.user.id === rec.borrower_id);
      if (!isOwner && !a) return json({ error: 'Only borrower or admin can add the pickup photo.', code: 'FORBIDDEN' }, 403);
      if (rec.out_photo_key) {
        return json({ error: 'A pickup photo is already saved for this loan.', code: 'OUT_PHOTO_ALREADY_EXISTS' }, 409);
      }
      const photoBytes = new Uint8Array(await photo.arrayBuffer());
      const outPhotoHash = await sha256Hex(photoBytes);
      const outPhotoKey = `borrow/${recordId}/out.jpg`;
      const now = Date.now();
      this.sql.exec('INSERT INTO photos (key, content_type, data, created_at) VALUES (?, ?, ?, ?)',
        outPhotoKey, photo.type, photoBytes, now);
      const updated = this.sql.exec(
        `UPDATE borrow_records SET out_photo_key = ?, out_photo_hash = ? WHERE id = ? AND status = 'ACTIVE' AND out_photo_key IS NULL`,
        outPhotoKey, outPhotoHash, recordId
      );
      if (updated.rowsWritten === 0) {
        this.sql.exec('DELETE FROM photos WHERE key = ?', outPhotoKey);
        return json({ error: 'A pickup photo was already saved for this loan.', code: 'OUT_PHOTO_ALREADY_EXISTS' }, 409);
      }
      this.log('PICKUP_PHOTO_ADDED', `Pickup condition photo recorded for ${rec.item_name}`, rec.item_id, u?.user?.id || rec.borrower_id);
      this.broadcast('wall:refresh', { reason: 'pickup_photo', itemId: rec.item_id });
      return json({ record: { id: recordId, itemId: rec.item_id, hasOutPhoto: true, outPhotoHash } });
    }

    // Lender confirms handover with checkbox approval
    const confirmHandoverMatch = pathname.match(/^\/api\/borrow\/([^/]+)\/confirm-handover$/);
    if (method === 'POST' && confirmHandoverMatch) {
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const body = await request.json().catch(() => ({}));
      if (!body.confirmed) {
        return json({ error: 'Please tick the confirmation checkbox before approving handover.', code: 'CONFIRMATION_REQUIRED' }, 400);
      }
      const recordId = String(confirmHandoverMatch[1] || '').trim();
      const rec = this.sql.exec(
        `SELECT br.id, br.item_id, br.borrower_id, br.status, br.handover_confirmed_at,
                i.name AS item_name, i.owner_user_id, u.name AS borrower_name
         FROM borrow_records br JOIN items i ON i.id = br.item_id
         LEFT JOIN users u ON u.id = br.borrower_id WHERE br.id = ?`,
        recordId
      ).toArray()[0];
      if (!rec) return json({ error: 'Borrow request not found.', code: 'RECORD_NOT_FOUND' }, 404);
      if (rec.status !== 'ACTIVE') return json({ error: 'This loan is no longer active.', code: 'NOT_ACTIVE' }, 409);
      const isOwner = Boolean(u && rec.owner_user_id && rec.owner_user_id === u.user.id);
      if (!isOwner && !a) return json({ error: 'Only the item lender can confirm this handover.', code: 'FORBIDDEN' }, 403);
      const now = Date.now();
      this.sql.exec(
        `UPDATE borrow_records
         SET handover_confirmed_at = COALESCE(handover_confirmed_at, ?),
             handover_confirmed_by = COALESCE(handover_confirmed_by, ?)
         WHERE id = ? AND status = 'ACTIVE'`,
        now, u ? u.user.id : 'ADMIN', recordId
      );
      if (!rec.handover_confirmed_at) {
        this.log('HANDOVER_CONFIRMED', `Lender approved handover of ${rec.item_name} to ${firstName(rec.borrower_name)}`, rec.item_id, u?.user?.id || null);
        this.broadcast('wall:refresh', { reason: 'handover_confirmed', itemId: rec.item_id });
      }
      return json({
        record: {
          id: recordId,
          itemId: rec.item_id,
          handoverConfirmed: true,
          handoverConfirmedAt: rec.handover_confirmed_at ? Number(rec.handover_confirmed_at) : now,
        },
      });
    }

    // Cancel unconfirmed peer borrow request
    const cancelReqMatch = pathname.match(/^\/api\/borrow\/([^/]+)\/cancel-request$/);
    if (method === 'POST' && cancelReqMatch) {
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const recordId = String(cancelReqMatch[1] || '').trim();
      const rec = this.sql.exec(
        `SELECT br.id, br.item_id, br.borrower_id, br.status, br.out_photo_key, br.handover_confirmed_at,
                i.name AS item_name, i.owner_user_id
         FROM borrow_records br JOIN items i ON i.id = br.item_id WHERE br.id = ?`,
        recordId
      ).toArray()[0];
      if (!rec) return json({ error: 'Borrow request not found.', code: 'RECORD_NOT_FOUND' }, 404);
      if (rec.status !== 'ACTIVE') return json({ error: 'This loan is no longer active.', code: 'NOT_ACTIVE' }, 409);
      if (rec.handover_confirmed_at) {
        return json({ error: 'Handover was already confirmed. Complete a normal return instead.', code: 'ALREADY_CONFIRMED' }, 409);
      }
      const isOwner = Boolean(u && rec.owner_user_id && rec.owner_user_id === u.user.id);
      const isBorrower = Boolean(u && rec.borrower_id === u.user.id);
      if (!isOwner && !isBorrower && !a) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
      const del = this.sql.exec(
        `DELETE FROM borrow_records WHERE id = ? AND status = 'ACTIVE' AND handover_confirmed_at IS NULL`,
        recordId
      );
      if (del.rowsWritten === 0) return json({ error: 'Request state changed.', code: 'CANCEL_CONFLICT' }, 409);
      if (rec.out_photo_key) this.sql.exec('DELETE FROM photos WHERE key = ?', rec.out_photo_key);
      this.sql.exec("UPDATE items SET status = 'AVAILABLE', maintenance_reason = NULL, updated_at = ? WHERE id = ?", Date.now(), rec.item_id);
      this.log('HANDOVER_CANCELLED', `${isOwner ? 'Lender' : isBorrower ? 'Borrower' : 'Admin'} cancelled unconfirmed request for ${rec.item_name}`, rec.item_id, u?.user?.id || rec.borrower_id);
      await this.scheduleNextAlarm();
      this.broadcast('wall:refresh', { reason: 'handover_cancelled', itemId: rec.item_id });
      return json({ ok: true, itemId: rec.item_id, status: 'AVAILABLE' });
    }

    // Escalate-Only Return with real Cloudflare edge Colo + cf-ray signed into SHA-256 receipt
    if (method === 'POST' && pathname === '/api/return') {
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const form = await request.formData();
      const recordId = String(form.get('recordId') || '').trim();
      const condition = String(form.get('condition') || '');
      const note = String(form.get('note') || '').trim() || null;
      if (!recordId || !['OK', 'MINOR_ISSUE', 'DAMAGED'].includes(condition)) {
        return json({ error: 'Valid recordId and condition required.', code: 'VALIDATION_ERROR' }, 400);
      }
      const rec = this.sql.exec(
        `SELECT br.*, i.name AS item_name, i.owner_user_id, i.owner_name
         FROM borrow_records br JOIN items i ON i.id = br.item_id WHERE br.id = ?`,
        recordId
      ).toArray()[0];
      if (!rec) return json({ error: 'Loan not found.', code: 'RECORD_NOT_FOUND' }, 404);
      if (rec.status !== 'ACTIVE') return json({ error: 'Already returned.', code: 'ALREADY_RETURNED' }, 409);
      const isOwner = Boolean(u && u.user.id === rec.borrower_id);
      if (!isOwner && !a) return json({ error: 'Only borrower or admin can return.', code: 'FORBIDDEN' }, 403);

      const photo = form.get('photo');
      let photoBytes = null;
      let photoMime = 'image/jpeg';
      let inPhotoKey = null;
      let inPhotoHash = null;
      const now = Date.now();
      if (photo && typeof photo !== 'string') {
        if (!ALLOWED_MIME.has(photo.type) || photo.size > MAX_PHOTO_BYTES) {
          return json({ error: 'Return photo must be JPEG/PNG/WebP under 3MB.', code: 'INVALID_PHOTO' }, 400);
        }
        photoBytes = new Uint8Array(await photo.arrayBuffer());
        photoMime = photo.type;
        inPhotoHash = await sha256Hex(photoBytes);
        inPhotoKey = `return/${recordId}/in.jpg`;
        this.sql.exec('INSERT OR REPLACE INTO photos (key, content_type, data, created_at) VALUES (?, ?, ?, ?)',
          inPhotoKey, photoMime, photoBytes, now);
      } else if (requirePhotos) {
        return json({ error: 'Return photo required.', code: 'PHOTO_REQUIRED' }, 400);
      }

      const wasLate = now > Number(rec.expected_return_at) ? 1 : 0;
      const aiRes = await this.runAiInspection(rec.item_name, photoBytes, photoMime, note);
      const vision = aiRes.verdict?.vision;
      const noteCheck = aiRes.verdict?.note;

      let nextStatus = 'AVAILABLE';
      let reason = null;
      let flag = null;
      let causedMaint = 0;

      if (condition === 'DAMAGED') {
        nextStatus = 'MAINTENANCE';
        reason = note || 'Reported damaged on return';
        flag = 'DAMAGED_REPORTED';
        causedMaint = 1;
      }
      if (vision?.damaged && vision.confidence >= 0.75) {
        nextStatus = 'MAINTENANCE';
        reason = reason || `AI check: ${vision.observation}`;
        flag = 'AI_DAMAGE';
        causedMaint = 1;
      } else if (noteCheck?.severity === 'major') {
        nextStatus = 'MAINTENANCE';
        reason = reason || `Note flagged major (${noteCheck.category})`;
        flag = flag || 'NOTE_MAJOR';
        causedMaint = 1;
      } else if (!flag && vision?.damaged) {
        flag = 'AI_DAMAGE';
      } else if (!flag && vision?.item_matches === false) {
        flag = 'PHOTO_MISMATCH';
      }

      // Peer-listed items require lender approval before finalizing return
      if (rec.owner_user_id && !a) {
        this.sql.exec(
          `UPDATE borrow_records
           SET return_requested_at = ?, was_late = ?, return_condition = ?, return_note = ?,
               in_photo_key = ?, in_photo_hash = ?, return_rejected_reason = NULL,
               ai_status = ?, ai_verdict = ?, flag = ?, caused_maintenance = ?
           WHERE id = ? AND status = 'ACTIVE'`,
          now, wasLate, condition, note, inPhotoKey, inPhotoHash,
          aiRes.aiStatus, aiRes.verdict ? JSON.stringify(aiRes.verdict) : null, flag, causedMaint, recordId
        );
        this.log('RETURN_REQUESTED', `${rec.item_name} return submitted (${condition}) — waiting for lender approval`, rec.item_id, rec.borrower_id);
        this.broadcast('wall:refresh', { reason: 'return_requested', itemId: rec.item_id, ownerUserId: rec.owner_user_id });
        return json({
          pendingApproval: true,
          itemStatus: 'BORROWED',
          record: {
            id: recordId, itemId: rec.item_id, itemName: rec.item_name,
            ownerFirstName: rec.owner_name ? firstName(rec.owner_name) : null,
            returnRequestedAt: now, needsReturnApproval: true,
            wasLate: Boolean(wasLate), returnCondition: condition, returnNote: note,
            aiStatus: aiRes.aiStatus, aiVerdict: aiRes.verdict, flag,
            outPhotoHash: rec.out_photo_hash || null, inPhotoHash,
          },
        });
      }

      // Sign the real edge PoP (request.cf.colo) and cf-ray into the receipt hash
      const receiptHash = await sha256Hex(
        [
          recordId,
          rec.item_id,
          rec.out_photo_hash || 'no-out',
          inPhotoHash || 'no-in',
          condition,
          String(now),
          edge.edgeColo || '',
          edge.cfRay || '',
        ].join('|')
      );

      const updated = this.sql.exec(
        `UPDATE borrow_records
         SET status = 'RETURNED', returned_at = ?, return_confirmed_at = ?, return_confirmed_by = ?,
             was_late = ?, return_condition = ?, return_note = ?,
             in_photo_key = ?, in_photo_hash = ?, receipt_hash = ?, edge_colo = ?, cf_ray = ?,
             ai_status = ?, ai_verdict = ?, flag = ?, caused_maintenance = ?
         WHERE id = ? AND status = 'ACTIVE'`,
        now, now, a ? 'ADMIN' : 'DESK', wasLate, condition, note, inPhotoKey, inPhotoHash, receiptHash,
        edge.edgeColo, edge.cfRay, aiRes.aiStatus,
        aiRes.verdict ? JSON.stringify(aiRes.verdict) : null, flag, causedMaint, recordId
      );
      if (updated.rowsWritten === 0) {
        if (inPhotoKey) this.sql.exec('DELETE FROM photos WHERE key = ?', inPhotoKey);
        return json({ error: 'This loan was already returned.', code: 'ALREADY_RETURNED' }, 409);
      }
      this.sql.exec('UPDATE items SET status = ?, maintenance_reason = ?, updated_at = ? WHERE id = ?',
        nextStatus, reason, now, rec.item_id);

      this.log('RETURNED', `${rec.item_name} returned (${condition})`, rec.item_id, rec.borrower_id);
      if (nextStatus === 'MAINTENANCE') this.log('MAINTENANCE', reason, rec.item_id, rec.borrower_id);
      else if (flag) this.log('FLAGGED', `${flag}`, rec.item_id, rec.borrower_id);

      await this.scheduleNextAlarm();
      this.broadcast('wall:refresh', { reason: 'return', itemId: rec.item_id, nextItemStatus: nextStatus });

      return json({
        pendingApproval: false,
        record: {
          id: recordId, itemId: rec.item_id, itemName: rec.item_name, returnedAt: now,
          wasLate: Boolean(wasLate), returnCondition: condition, returnNote: note,
          aiStatus: aiRes.aiStatus, aiVerdict: aiRes.verdict, flag,
          outPhotoHash: rec.out_photo_hash || null, inPhotoHash, receiptHash,
          edgeColo: edge.edgeColo, cfRay: edge.cfRay,
        },
        itemStatus: nextStatus,
        maintenanceReason: reason,
        loopScore: this.computeLoopScore(rec.borrower_id),
      });
    }

    // Lender approves pending return
    const confirmReturnMatch = pathname.match(/^\/api\/borrow\/([^/]+)\/confirm-return$/);
    if (method === 'POST' && confirmReturnMatch) {
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const body = await request.json().catch(() => ({}));
      if (!body.confirmed) {
        return json({ error: 'Please tick the confirmation checkbox before approving return.', code: 'CONFIRMATION_REQUIRED' }, 400);
      }
      const recordId = String(confirmReturnMatch[1] || '').trim();
      const rec = this.sql.exec(
        `SELECT br.*, i.name AS item_name, i.owner_user_id, u.name AS borrower_name
         FROM borrow_records br JOIN items i ON i.id = br.item_id
         LEFT JOIN users u ON u.id = br.borrower_id WHERE br.id = ?`,
        recordId
      ).toArray()[0];
      if (!rec) return json({ error: 'Loan not found.', code: 'RECORD_NOT_FOUND' }, 404);
      if (rec.status !== 'ACTIVE') return json({ error: 'Already finalized.', code: 'ALREADY_RETURNED' }, 409);
      if (!rec.return_requested_at) return json({ error: 'No pending return request yet.', code: 'RETURN_NOT_REQUESTED' }, 409);
      const isItemOwner = Boolean(u && rec.owner_user_id && rec.owner_user_id === u.user.id);
      if (!isItemOwner && !a) return json({ error: 'Only the item lender can approve this return.', code: 'FORBIDDEN' }, 403);
      const now = Date.now();
      const verdict = rec.ai_verdict ? JSON.parse(rec.ai_verdict) : null;
      const vision = verdict?.vision;
      const noteCheck = verdict?.note;
      const condition = rec.return_condition || 'OK';
      let nextStatus = 'AVAILABLE';
      let reason = null;
      let flag = rec.flag || null;
      let causedMaint = Number(rec.caused_maintenance || 0);
      if (condition === 'DAMAGED') {
        nextStatus = 'MAINTENANCE'; reason = rec.return_note || 'Reported damaged on return'; flag = flag || 'DAMAGED_REPORTED'; causedMaint = 1;
      } else if (vision?.damaged && vision.confidence >= 0.75) {
        nextStatus = 'MAINTENANCE'; reason = `AI check: ${vision.observation}`; flag = flag || 'AI_DAMAGE'; causedMaint = 1;
      } else if (noteCheck?.severity === 'major') {
        nextStatus = 'MAINTENANCE'; reason = `Note flagged major (${noteCheck.category})`; flag = flag || 'NOTE_MAJOR'; causedMaint = 1;
      }
      const receiptHash = await sha256Hex([recordId, rec.item_id, rec.out_photo_hash || 'no-out', rec.in_photo_hash || 'no-in', condition, String(now), edge.edgeColo || '', edge.cfRay || ''].join('|'));
      const upd = this.sql.exec(
        `UPDATE borrow_records
         SET status = 'RETURNED', returned_at = ?, return_confirmed_at = ?, return_confirmed_by = ?,
             receipt_hash = ?, edge_colo = ?, cf_ray = ?, flag = ?, caused_maintenance = ?
         WHERE id = ? AND status = 'ACTIVE' AND return_requested_at IS NOT NULL`,
        now, now, u ? u.user.id : 'ADMIN', receiptHash, edge.edgeColo, edge.cfRay, flag, causedMaint, recordId
      );
      if (upd.rowsWritten === 0) return json({ error: 'Return status changed.', code: 'RETURN_CONFLICT' }, 409);
      this.sql.exec('UPDATE items SET status = ?, maintenance_reason = ?, updated_at = ? WHERE id = ?', nextStatus, reason, now, rec.item_id);
      this.log('RETURN_CONFIRMED', `Lender approved return of ${rec.item_name} (${condition})`, rec.item_id, u?.user?.id || rec.borrower_id);
      await this.scheduleNextAlarm();
      this.broadcast('wall:refresh', { reason: 'return_confirmed', itemId: rec.item_id, nextItemStatus: nextStatus });
      return json({
        record: { id: recordId, itemId: rec.item_id, itemName: rec.item_name, returnedAt: now, returnConfirmedAt: now, wasLate: Boolean(rec.was_late), returnCondition: condition, returnNote: rec.return_note || null, flag, causedMaintenance: Boolean(causedMaint), outPhotoHash: rec.out_photo_hash || null, inPhotoHash: rec.in_photo_hash || null, receiptHash },
        itemStatus: nextStatus, maintenanceReason: reason, loopScore: this.computeLoopScore(rec.borrower_id),
      });
    }

    // Lender rejects/disputes pending return
    const rejectReturnMatch = pathname.match(/^\/api\/borrow\/([^/]+)\/reject-return$/);
    if (method === 'POST' && rejectReturnMatch) {
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const body = await request.json().catch(() => ({}));
      const reason = String(body.reason || '').trim().slice(0, 300) || 'Condition not approved yet — please check with the lender and resubmit return.';
      const holdForMaintenance = Boolean(body.holdForMaintenance);
      const recordId = String(rejectReturnMatch[1] || '').trim();
      const rec = this.sql.exec(
        `SELECT br.*, i.name AS item_name, i.owner_user_id FROM borrow_records br JOIN items i ON i.id = br.item_id WHERE br.id = ?`,
        recordId
      ).toArray()[0];
      if (!rec) return json({ error: 'Loan not found.', code: 'RECORD_NOT_FOUND' }, 404);
      if (rec.status !== 'ACTIVE') return json({ error: 'Loan is no longer active.', code: 'NOT_ACTIVE' }, 409);
      const isItemOwner = Boolean(u && rec.owner_user_id && rec.owner_user_id === u.user.id);
      if (!isItemOwner && !a) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
      const now = Date.now();
      if (holdForMaintenance) {
        const receiptHash = await sha256Hex([recordId, rec.item_id, rec.out_photo_hash || 'no-out', rec.in_photo_hash || 'no-in', 'DAMAGED', String(now), edge.edgeColo || '', edge.cfRay || ''].join('|'));
        this.sql.exec(
          `UPDATE borrow_records SET status = 'RETURNED', returned_at = ?, return_confirmed_at = ?, return_confirmed_by = ?, return_condition = 'DAMAGED', return_rejected_reason = ?, flag = 'LENDER_DISPUTE', caused_maintenance = 1, receipt_hash = ? WHERE id = ? AND status = 'ACTIVE'`,
          now, now, u ? u.user.id : 'ADMIN', reason, receiptHash, recordId
        );
        this.sql.exec("UPDATE items SET status = 'MAINTENANCE', maintenance_reason = ?, updated_at = ? WHERE id = ?", reason, now, rec.item_id);
        this.log('MAINTENANCE', `Lender disputed return of ${rec.item_name}: ${reason}`, rec.item_id, u?.user?.id || rec.borrower_id);
        await this.scheduleNextAlarm();
        this.broadcast('wall:refresh', { reason: 'return_disputed', itemId: rec.item_id, nextItemStatus: 'MAINTENANCE' });
        return json({ ok: true, itemStatus: 'MAINTENANCE', reason });
      }
      this.sql.exec('UPDATE borrow_records SET return_requested_at = NULL, return_rejected_reason = ? WHERE id = ? AND status = \'ACTIVE\'', reason, recordId);
      this.log('RETURN_REJECTED', `Lender rejected return request for ${rec.item_name}: ${reason}`, rec.item_id, u?.user?.id || rec.borrower_id);
      this.broadcast('wall:refresh', { reason: 'return_rejected', itemId: rec.item_id });
      return json({ ok: true, itemStatus: 'BORROWED', reason });
    }

    // Authorized photos
    const photoMatch = pathname.match(/^\/api\/photos\/([^/]+)\/(out|in)$/);
    if (method === 'GET' && photoMatch) {
      const [, recordId, kind] = photoMatch;
      const u = await this.getUserSession(request);
      const a = await this.getAdminSession(request);
      if (!u && !a) return json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' }, 401);
      const rec = this.sql.exec(
        `SELECT br.borrower_id, br.out_photo_key, br.in_photo_key, i.owner_user_id
         FROM borrow_records br JOIN items i ON i.id = br.item_id WHERE br.id = ?`,
        recordId
      ).toArray()[0];
      if (!rec) return json({ error: 'Not found.', code: 'NOT_FOUND' }, 404);
      const isBorrower = Boolean(u && u.user.id === rec.borrower_id);
      const isItemOwner = Boolean(u && rec.owner_user_id && u.user.id === rec.owner_user_id);
      if (!a && !isBorrower && !isItemOwner) return json({ error: 'Forbidden.', code: 'FORBIDDEN' }, 403);
      const key = kind === 'out' ? rec.out_photo_key : rec.in_photo_key;
      if (!key) return json({ error: 'No photo.', code: 'NOT_FOUND' }, 404);
      const p = this.sql.exec('SELECT content_type, data FROM photos WHERE key = ?', key).toArray()[0];
      if (!p) return json({ error: 'Missing photo.', code: 'NOT_FOUND' }, 404);
      return new Response(p.data, {
        headers: { 'Content-Type': p.content_type, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' },
      });
    }

    // Admin auth
    if (method === 'GET' && pathname === '/api/admin/status') {
      const s = await this.getAdminSession(request);
      return json({
        configured: Boolean(this.env.ADMIN_KEY),
        source: 'env',
        setupRequired: false,
        authenticated: Boolean(s),
      });
    }
    if (method === 'POST' && pathname === '/api/admin/login') {
      if (!this.env.ADMIN_KEY) {
        return json({
          error: 'ADMIN_KEY secret is not configured on this Worker yet. Set it with: cf workers secrets update ADMIN_KEY',
          code: 'ADMIN_KEY_NOT_CONFIGURED',
        }, 503);
      }
      const body = await request.json().catch(() => ({}));
      const expected = await sha256Hex(String(this.env.ADMIN_KEY));
      const candidate = await sha256Hex(String(body.key || ''));
      if (!timingSafeEqualHex(expected, candidate)) {
        return json({ error: 'Invalid admin key.', code: 'INVALID_ADMIN_KEY' }, 401);
      }
      const token = randomBase64Url(32);
      this.sql.exec('INSERT INTO sessions (token_hash, user_id, kind, expires_at) VALUES (?, NULL, ?, ?)',
        await sha256Hex(token), 'ADMIN', Date.now() + ADMIN_SESSION_MS);
      return json({ ok: true, token }, 200, { 'Set-Cookie': sessionCookieHeader(ADMIN_COOKIE, token, ADMIN_SESSION_MS / 1000) });
    }
    if (method === 'POST' && pathname === '/api/admin/logout') {
      const s = await this.getAdminSession(request);
      if (s) this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', s.tokenHash);
      return json({ ok: true }, 200, { 'Set-Cookie': clearCookieHeader(ADMIN_COOKIE) });
    }

    // Protected admin endpoints
    if (pathname.startsWith('/api/admin/')) {
      const admin = await this.getAdminSession(request);
      if (!admin) return json({ error: 'Admin sign-in required.', code: 'ADMIN_UNAUTHENTICATED' }, 401);

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const now = Date.now();
        const counts = this.sql.exec(
          `SELECT COUNT(*) AS total,
             SUM(CASE WHEN status='AVAILABLE' THEN 1 ELSE 0 END) AS available,
             SUM(CASE WHEN status='BORROWED' THEN 1 ELSE 0 END) AS borrowed,
             SUM(CASE WHEN status='MAINTENANCE' THEN 1 ELSE 0 END) AS maintenance
           FROM items`
        ).one();
        const overdue = this.sql.exec(`SELECT COUNT(*) AS c FROM borrow_records WHERE status='ACTIVE' AND expected_return_at < ?`, now).one().c;
        const activeLoans = this.sql.exec(
          `SELECT br.*, i.name AS item_name, u.name AS borrower_name, u.student_id
           FROM borrow_records br JOIN items i ON i.id = br.item_id JOIN users u ON u.id = br.borrower_id
           WHERE br.status = 'ACTIVE' ORDER BY br.expected_return_at ASC`
        ).toArray();
        const activity = this.sql.exec(
          `SELECT al.*, i.name AS item_name FROM activity_logs al LEFT JOIN items i ON i.id = al.item_id ORDER BY al.created_at DESC LIMIT 20`
        ).toArray();
        return json({
          counts: {
            total: Number(counts.total || 0), available: Number(counts.available || 0),
            borrowed: Number(counts.borrowed || 0), overdue: Number(overdue || 0),
            maintenance: Number(counts.maintenance || 0),
          },
          activeLoans: activeLoans.map((r) => ({
            id: r.id, itemId: r.item_id, itemName: r.item_name, borrowerName: r.borrower_name,
            studentId: r.student_id, borrowedAt: r.borrowed_at, expectedReturnAt: r.expected_return_at,
            isOverdue: r.expected_return_at < now,
          })),
          activity: activity.map((a) => ({ id: a.id, itemId: a.item_id, action: a.action, details: a.details, createdAt: a.created_at })),
        });
      }

      if (method === 'GET' && pathname === '/api/admin/items') {
        const rows = this.sql.exec(
          `SELECT i.*, (SELECT COUNT(*) FROM borrow_records br WHERE br.item_id = i.id) AS total_loans FROM items i ORDER BY i.created_at DESC`
        ).toArray();
        return json({
          items: rows.map((r) => ({
            id: r.id, name: r.name, category: r.category, location: r.location,
            status: r.status, maintenanceReason: r.maintenance_reason,
            ...formatPricingFields(r), ownerName: r.owner_name || null, ownerEmail: r.owner_email || null, ownerPhone: r.owner_phone || null,
            qrImageUrl: `/api/items/${r.id}/qr`, qrDataUrl: r.qr_data_url || null,
            totalLoans: Number(r.total_loans || 0),
          })),
        });
      }

      if (method === 'POST' && pathname === '/api/admin/items') {
        const body = await request.json().catch(() => ({}));
        const name = String(body.name || '').trim();
        const category = String(body.category || '').trim();
        const location = String(body.location || '').trim();
        if (!name || !category || !location) return json({ error: 'Name, category, and location required.', code: 'VALIDATION_ERROR' }, 400);
        const pricingMode = body.pricingMode === 'PAID' ? 'PAID' : 'FREE';
        let priceAmount = 0;
        let priceDurationHours = null;
        if (pricingMode === 'PAID') {
          priceAmount = Math.round(Number(body.priceAmount || 0));
          priceDurationHours = Number(body.priceDurationHours || 0);
          if (priceAmount < 1 || priceAmount > 5000 || !Number.isFinite(priceDurationHours) || priceDurationHours < 0.5 || priceDurationHours > 48) {
            return json({ error: 'Paid price must be ₹1–₹5,000 for 0.5–48 hours.', code: 'INVALID_PRICE' }, 400);
          }
        }
        const customCode = body.id ? normalizeCode(body.id) : '';
        let code = '';
        if (customCode) {
          if (customCode.length < 3 || customCode.length > 10) {
            return json({ error: 'Item code must be 3–10 letters or numbers.', code: 'VALIDATION_ERROR' }, 400);
          }
          if (this.sql.exec('SELECT 1 FROM items WHERE id = ?', customCode).toArray().length) {
            return json({ error: `Item code ${customCode} already exists.`, code: 'DUPLICATE_CODE' }, 409);
          }
          code = customCode;
        } else {
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const candidate = generateCode(6);
            if (!this.sql.exec('SELECT 1 FROM items WHERE id = ?', candidate).toArray().length) {
              code = candidate;
              break;
            }
          }
          if (!code) return json({ error: 'Could not allocate unique code.', code: 'CODE_EXHAUSTED' }, 503);
        }
        const itemUrl = `${url.origin}/item/${code}`;
        const qrDataUrl = svgToDataUrl(await generateQrSvg(itemUrl));
        const now = Date.now();
        try {
          this.sql.exec(
            `INSERT INTO items (id, name, category, location, status, maintenance_reason, pricing_mode, price_amount, price_duration_hours, qr_data_url, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?, ?, ?, ?, ?)`,
            code, name, category, location, pricingMode, priceAmount, priceDurationHours, qrDataUrl, now, now
          );
        } catch (err) {
          if (String(err?.message || '').toUpperCase().includes('UNIQUE')) {
            return json({ error: `Item code ${code} already exists.`, code: 'DUPLICATE_CODE' }, 409);
          }
          throw err;
        }
        this.log('REGISTERED', `${name} added at ${location}`, code, null);
        this.broadcast('wall:refresh', { reason: 'item:add', itemId: code });
        return json({
          item: { id: code, name, category, location, status: 'AVAILABLE', pricingMode, priceAmount, priceDurationHours, isPeerItem: false, productUrl: itemUrl, qrImageUrl: `/api/items/${code}/qr`, qrDataUrl, totalLoans: 0 },
          qrCode: { format: 'svg', url: itemUrl, imageUrl: `/api/items/${code}/qr`, downloadUrl: `/api/items/${code}/qr?download=1`, dataUrl: qrDataUrl },
        }, 201);
      }

      const patchItemMatch = pathname.match(/^\/api\/admin\/items\/([^/]+)$/);
      if (method === 'PATCH' && patchItemMatch) {
        const code = normalizeCode(patchItemMatch[1]);
        const existing = this.sql.exec('SELECT * FROM items WHERE id = ?', code).toArray()[0];
        if (!existing) return json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' }, 404);
        const body = await request.json().catch(() => ({}));
        if (body.status && existing.status === 'BORROWED') {
          return json({ error: 'Cannot change status while item is borrowed.', code: 'ITEM_BORROWED' }, 409);
        }
        const name = body.name ? String(body.name).trim() : existing.name;
        const category = body.category ? String(body.category).trim() : existing.category;
        const location = body.location ? String(body.location).trim() : existing.location;
        const status = body.status && ['AVAILABLE', 'MAINTENANCE'].includes(body.status) ? body.status : existing.status;
        const reason = status === 'AVAILABLE' ? null : (body.maintenanceReason ?? existing.maintenance_reason);
        const pricingMode = body.pricingMode ? (body.pricingMode === 'PAID' ? 'PAID' : 'FREE') : (existing.pricing_mode === 'PAID' ? 'PAID' : 'FREE');
        let priceAmount = pricingMode === 'PAID' ? Math.round(Number(body.priceAmount ?? existing.price_amount ?? 0)) : 0;
        let priceDurationHours = pricingMode === 'PAID' ? Number(body.priceDurationHours ?? existing.price_duration_hours ?? 1) : null;
        if (pricingMode === 'PAID' && (priceAmount < 1 || priceAmount > 5000 || !Number.isFinite(priceDurationHours) || priceDurationHours < 0.5 || priceDurationHours > 48)) {
          return json({ error: 'Paid price must be ₹1–₹5,000 for 0.5–48 hours.', code: 'INVALID_PRICE' }, 400);
        }
        this.sql.exec(
          `UPDATE items
           SET name=?, category=?, location=?, status=?, maintenance_reason=?, pricing_mode=?, price_amount=?, price_duration_hours=?,
               hold_user_id = CASE WHEN ? = 'MAINTENANCE' THEN NULL ELSE hold_user_id END,
               hold_user_name = CASE WHEN ? = 'MAINTENANCE' THEN NULL ELSE hold_user_name END,
               hold_expires_at = CASE WHEN ? = 'MAINTENANCE' THEN NULL ELSE hold_expires_at END,
               updated_at=?
           WHERE id=?`,
          name, category, location, status, reason, pricingMode, priceAmount, priceDurationHours, status, status, status, Date.now(), code
        );
        this.broadcast('wall:refresh', { reason: 'item:update', itemId: code });
        return json({ item: { id: code, name, category, location, status, maintenanceReason: reason, pricingMode, priceAmount, priceDurationHours } });
      }

      const histMatch = pathname.match(/^\/api\/admin\/items\/([^/]+)\/history$/);
      if (method === 'GET' && histMatch) {
        const code = normalizeCode(histMatch[1]);
        const item = this.sql.exec('SELECT * FROM items WHERE id = ?', code).toArray()[0];
        if (!item) return json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' }, 404);
        const records = this.sql.exec(
          `SELECT br.*, u.name AS borrower_name, u.student_id FROM borrow_records br JOIN users u ON u.id = br.borrower_id WHERE br.item_id = ? ORDER BY br.borrowed_at DESC`,
          code
        ).toArray();
        return json({
          item: { id: item.id, name: item.name, category: item.category, location: item.location, status: item.status, maintenanceReason: item.maintenance_reason },
          records: records.map((r) => ({
            id: r.id, borrowerName: r.borrower_name, studentId: r.student_id, borrowedAt: r.borrowed_at,
            expectedReturnAt: r.expected_return_at, returnedAt: r.returned_at, status: r.status,
            hasOutPhoto: Boolean(r.out_photo_key), hasInPhoto: Boolean(r.in_photo_key),
            returnCondition: r.return_condition, returnNote: r.return_note, wasLate: r.was_late === 1,
            aiStatus: r.ai_status, aiVerdict: r.ai_verdict ? parseJsonDefensively(r.ai_verdict) : null,
            flag: r.flag, outPhotoHash: r.out_photo_hash, inPhotoHash: r.in_photo_hash, receiptHash: r.receipt_hash,
            edgeColo: r.edge_colo || null, cfRay: r.cf_ray || null,
          })),
        });
      }

      if (method === 'GET' && pathname === '/api/admin/loans/active') {
        const now = Date.now();
        const rows = this.sql.exec(
          `SELECT br.*, i.name AS item_name, u.name AS borrower_name, u.student_id
           FROM borrow_records br JOIN items i ON i.id = br.item_id JOIN users u ON u.id = br.borrower_id
           WHERE br.status = 'ACTIVE' ORDER BY br.expected_return_at ASC`
        ).toArray();
        return json({
          loans: rows.map((r) => ({
            id: r.id, itemId: r.item_id, itemName: r.item_name, borrowerName: r.borrower_name,
            studentId: r.student_id, borrowedAt: r.borrowed_at, expectedReturnAt: r.expected_return_at,
            isOverdue: r.expected_return_at < now,
          })),
        });
      }

      if (method === 'GET' && pathname === '/api/admin/loans/overdue') {
        const now = Date.now();
        const rows = this.sql.exec(
          `SELECT br.*, i.name AS item_name, u.name AS borrower_name, u.student_id
           FROM borrow_records br JOIN items i ON i.id = br.item_id JOIN users u ON u.id = br.borrower_id
           WHERE br.status = 'ACTIVE' AND br.expected_return_at < ? ORDER BY br.expected_return_at ASC`,
          now
        ).toArray();
        return json({
          loans: rows.map((r) => ({
            id: r.id, itemId: r.item_id, itemName: r.item_name, borrowerName: r.borrower_name,
            studentId: r.student_id, borrowedAt: r.borrowed_at, expectedReturnAt: r.expected_return_at,
            overdueMinutes: Math.max(1, Math.round((now - r.expected_return_at) / 60000)),
          })),
        });
      }

      if (method === 'GET' && pathname === '/api/admin/review') {
        const maintenanceItems = this.sql.exec(`SELECT * FROM items WHERE status = 'MAINTENANCE' ORDER BY updated_at DESC`).toArray();
        const flaggedRecords = this.sql.exec(
          `SELECT br.*, i.name AS item_name, i.status AS item_status, u.name AS borrower_name, u.student_id
           FROM borrow_records br
           JOIN items i ON i.id = br.item_id JOIN users u ON u.id = br.borrower_id
           WHERE br.flag IS NOT NULL OR br.return_condition IN ('MINOR_ISSUE','DAMAGED') ORDER BY br.returned_at DESC LIMIT 40`
        ).toArray();
        return json({
          maintenanceItems: maintenanceItems.map((i) => ({
            id: i.id, name: i.name, category: i.category, location: i.location,
            maintenanceReason: i.maintenance_reason, updatedAt: i.updated_at,
          })),
          flaggedRecords: flaggedRecords.map((r) => ({
            id: r.id, itemId: r.item_id, itemName: r.item_name, itemStatus: r.item_status,
            borrowerName: r.borrower_name, studentId: r.student_id,
            returnedAt: r.returned_at, returnCondition: r.return_condition, returnNote: r.return_note,
            aiStatus: r.ai_status, aiVerdict: r.ai_verdict ? parseJsonDefensively(r.ai_verdict) : null,
            flag: r.flag, causedMaintenance: r.caused_maintenance === 1,
            hasOutPhoto: Boolean(r.out_photo_key), hasInPhoto: Boolean(r.in_photo_key),
          })),
        });
      }

      const resolveMatch = pathname.match(/^\/api\/admin\/items\/([^/]+)\/resolve$/);
      if (method === 'POST' && resolveMatch) {
        const code = normalizeCode(resolveMatch[1]);
        const item = this.sql.exec('SELECT id, status FROM items WHERE id = ?', code).toArray()[0];
        if (!item) return json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' }, 404);
        if (item.status !== 'MAINTENANCE') {
          return json({ error: `Item is ${item.status}, not in maintenance.`, code: 'INVALID_STATUS' }, 409);
        }
        const body = await request.json().catch(() => ({}));
        const note = String(body.note || '').trim() || 'Cleared from review queue';
        this.sql.exec(`UPDATE items SET status = 'AVAILABLE', maintenance_reason = NULL, updated_at = ? WHERE id = ?`, Date.now(), code);
        this.log('RESOLVED', note, code, null);
        this.broadcast('wall:refresh', { reason: 'resolve', itemId: code });
        return json({ ok: true, itemId: code, status: 'AVAILABLE' });
      }

      const delItemMatch = pathname.match(/^\/api\/admin\/items\/([^/]+)$/);
      if (method === 'DELETE' && delItemMatch) {
        const code = normalizeCode(delItemMatch[1]);
        const existing = this.sql.exec('SELECT id FROM items WHERE id = ?', code).toArray()[0];
        if (!existing) return json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' }, 404);
        const recs = this.sql.exec('SELECT out_photo_key, in_photo_key FROM borrow_records WHERE item_id = ?', code).toArray();
        for (const r of recs) {
          if (r.out_photo_key) this.sql.exec('DELETE FROM photos WHERE key = ?', r.out_photo_key);
          if (r.in_photo_key) this.sql.exec('DELETE FROM photos WHERE key = ?', r.in_photo_key);
        }
        this.sql.exec('DELETE FROM borrow_records WHERE item_id = ?', code);
        this.sql.exec('DELETE FROM activity_logs WHERE item_id = ?', code);
        this.sql.exec('DELETE FROM items WHERE id = ?', code);
        await this.scheduleNextAlarm();
        this.broadcast('wall:refresh', { reason: 'item:delete', itemId: code });
        return json({ ok: true });
      }

      if (method === 'DELETE' && pathname === '/api/admin/test-users') {
        const prefix = String(url.searchParams.get('prefix') || '').toUpperCase();
        if (!prefix.startsWith('RACE_')) return json({ error: 'RACE_ prefix required.', code: 'INVALID_PREFIX' }, 400);
        const users = this.sql.exec('SELECT id FROM users WHERE student_id LIKE ?', `${prefix}%`).toArray();
        for (const u of users) {
          const recs = this.sql.exec('SELECT out_photo_key, in_photo_key FROM borrow_records WHERE borrower_id = ?', u.id).toArray();
          for (const r of recs) {
            if (r.out_photo_key) this.sql.exec('DELETE FROM photos WHERE key = ?', r.out_photo_key);
            if (r.in_photo_key) this.sql.exec('DELETE FROM photos WHERE key = ?', r.in_photo_key);
          }
          this.sql.exec('DELETE FROM sessions WHERE user_id = ?', u.id);
          this.sql.exec('DELETE FROM activity_logs WHERE user_id = ?', u.id);
          this.sql.exec('DELETE FROM borrow_records WHERE borrower_id = ?', u.id);
          this.sql.exec('DELETE FROM users WHERE id = ?', u.id);
        }
        await this.scheduleNextAlarm();
        return json({ ok: true, deleted: users.length });
      }
    }

    return json({ error: 'Route not found in Worker.', code: 'NOT_FOUND' }, 404);
    } catch (err) {
      return json({ error: err?.message || 'Unexpected Worker error.', code: 'INTERNAL_ERROR' }, 500);
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      // Forward real Cloudflare edge metadata into the Durable Object
      const headers = new Headers(request.headers);
      if (request.cf?.colo) headers.set('X-Edge-Colo', request.cf.colo);
      const ray = request.headers.get('cf-ray');
      if (ray) headers.set('X-Edge-Ray', ray);
      const forwarded = new Request(request, { headers });
      const id = env.DESK_ROOM.idFromName('main-desk');
      return env.DESK_ROOM.get(id).fetch(forwarded);
    }
    return env.ASSETS.fetch(request);
  },
  // TODO(verify): add "triggers": { "crons": ["* * * * *"] } in wrangler.jsonc if scheduled housekeeping cron is desired.
  async scheduled(_controller, env, ctx) {
    const id = env.DESK_ROOM.idFromName('main-desk');
    ctx.waitUntil(env.DESK_ROOM.get(id).fetch(new Request('https://internal/api/lend/browse')));
  },
};
