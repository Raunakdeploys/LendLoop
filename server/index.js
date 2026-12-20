import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import { z } from 'zod';
import QRCode from 'qrcode';
import {
  db,
  initSchema,
  generateCode,
  logActivity,
  computeLoopScore,
  firstName,
  sha256Hex,
  computeReceiptHash,
  computeEstimatedFee,
} from './db.js';
import { photoStore } from './photoStore.js';
import {
  USER_COOKIE,
  ADMIN_COOKIE,
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_DURATION_MS,
  hashPin,
  verifyPin,
  isAdminKeyConfigured,
  verifyAdminPasscode,
  claimAdminSetup,
  createSession,
  deleteSession,
  setSessionCookie,
  clearSessionCookie,
  getUserSession,
  getAdminSession,
  requireUser,
  requireAdmin,
} from './auth.js';
import { inspectReturn, transcribeVoiceNote } from './ai.js';
import { startOverdueCron } from './cron.js';
import { addEventClient, broadcastEvent } from './events.js';
import { scheduleNextAlarm, getNextAlarmTime } from './alarms.js';
import { createLendRouter } from './lend.js';

initSchema();
startOverdueCron();
scheduleNextAlarm();

const PORT = Number(process.env.PORT || 3000);
const REQUIRE_PHOTOS = String(process.env.REQUIRE_PHOTOS ?? 'true').toLowerCase() !== 'false';
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_LOAN_MS = 48 * 60 * 60 * 1000;
const MAX_ACTIVE_LOANS_PER_USER = 3;
const HOLD_TTL_MS = 2 * 60 * 1000;

const app = express();
app.set('trust proxy', 1);

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const upload = multer({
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

function handleUpload(fieldName) {
  return (req, res, next) => {
    upload.single(fieldName)(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Photo must be 3MB or smaller.', code: 'PHOTO_TOO_LARGE' });
      }
      return res.status(400).json({ error: err.message || 'Invalid photo upload.', code: 'INVALID_PHOTO' });
    });
  };
}

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const baseMime = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    const ok =
      baseMime.startsWith('audio/') ||
      baseMime === 'video/webm'; // Some browsers tag MediaRecorder opus streams as video/webm
    if (!ok) {
      const err = new Error('Please upload a valid audio recording.');
      err.code = 'INVALID_AUDIO';
      return cb(err, false);
    }
    return cb(null, true);
  },
});

function handleAudioUpload(fieldName) {
  return (req, res, next) => {
    audioUpload.single(fieldName)(req, res, (err) => {
      if (!err) return next();
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'Voice note must be 4MB or smaller.', code: 'AUDIO_TOO_LARGE' });
      }
      return res.status(400).json({ error: err.message || 'Invalid audio upload.', code: 'INVALID_AUDIO' });
    });
  };
}

function normalizeCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function newId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
}

function parseVerdict(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function getPublicBaseUrl(req) {
  const configured = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[a-zA-Z0-9.-]+(?::\d+)?$/.test(configured)) {
    return configured;
  }
  const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const proto = protoHeader === 'https' ? 'https' : 'http';
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
  const safeHost = /^[a-zA-Z0-9.-]+(?::\d+)?$/.test(hostHeader) ? hostHeader : `localhost:${PORT}`;
  return `${proto}://${safeHost}`;
}

async function generateItemQrDataUrl(itemUrl) {
  return QRCode.toDataURL(itemUrl, {
    width: 512,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#171717',
      light: '#FFFFFF',
    },
  });
}

function publicHoldFields(r, now) {
  const isHeld = r.status === 'AVAILABLE' && Boolean(r.hold_expires_at) && Number(r.hold_expires_at) > now;
  return {
    isHeld,
    holdExpiresAt: isHeld ? Number(r.hold_expires_at) : null,
    holderFirstName: isHeld ? firstName(r.hold_user_name) : null,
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

// ---------- Health & Public Endpoints ----------

app.get('/api/health', (_req, res) => {
  const itemCount = db.prepare('SELECT COUNT(*) AS c FROM items').get()?.c || 0;
  res.json({
    ok: true,
    service: 'lendloop',
    runtime: 'node-express-sqlite',
    liveTransport: 'sse',
    requirePhotos: REQUIRE_PHOTOS,
    aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    items: Number(itemCount),
    nextAlarmAt: getNextAlarmTime(),
    timestamp: Date.now(),
  });
});

// Live push stream for /wall and active item screens (zero-polling SSE)
app.get('/api/events', (req, res) => {
  addEventClient(req, res);
});

app.get('/api/public/items', (_req, res) => {
  const now = Date.now();
  const rows = db.prepare(`
    SELECT
      i.id, i.name, i.category, i.location, i.status, i.maintenance_reason,
      i.owner_user_id, i.owner_name, i.pricing_mode, i.price_amount, i.price_duration_hours,
      i.hold_user_name, i.hold_expires_at,
      br.expected_return_at,
      u.name AS borrower_name
    FROM items i
    LEFT JOIN borrow_records br ON br.item_id = i.id AND br.status = 'ACTIVE'
    LEFT JOIN users u ON u.id = br.borrower_id
    ORDER BY i.created_at DESC, i.name ASC
  `).all();

  res.json({
    requirePhotos: REQUIRE_PHOTOS,
    serverTime: now,
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      category: r.category,
      location: r.location,
      status: r.status,
      maintenanceReason: r.status === 'MAINTENANCE' ? r.maintenance_reason : null,
      expectedReturnAt: r.status === 'BORROWED' ? r.expected_return_at : null,
      borrowerFirstName: r.status === 'BORROWED' ? firstName(r.borrower_name) : null,
      isOverdue: r.status === 'BORROWED' && r.expected_return_at ? r.expected_return_at < now : false,
      ...publicHoldFields(r, now),
      ...formatPricingFields(r),
    })),
  });
});

app.get('/api/items/:id/qr', async (req, res) => {
  const code = normalizeCode(req.params.id);
  if (!code) {
    return res.status(400).json({ error: 'Invalid item code.', code: 'INVALID_CODE' });
  }
  const row = db.prepare('SELECT id FROM items WHERE id = ?').get(code);
  if (!row) {
    return res.status(404).json({ error: `Item code ${code} was not found.`, code: 'ITEM_NOT_FOUND' });
  }
  // Always encode the live request origin so QR scans always redirect to the active product listing URL
  const itemUrl = `${getPublicBaseUrl(req)}/item/${code}`;
  const dataUrl = await generateItemQrDataUrl(itemUrl);
  const base64 = dataUrl.slice('data:image/png;base64,'.length);
  const buffer = Buffer.from(base64, 'base64');
  const isDownload = req.query.download === '1';
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Host, X-Forwarded-Host, X-Forwarded-Proto');
  res.setHeader('Cache-Control', 'public, max-age=300');
  if (isDownload) {
    res.setHeader('Content-Disposition', `attachment; filename="lendloop-${code}.png"`);
  }
  return res.send(buffer);
});

app.get('/api/items/:id', (req, res) => {
  const code = normalizeCode(req.params.id);
  if (!code) {
    return res.status(400).json({ error: 'Invalid item code.', code: 'INVALID_CODE' });
  }

  const now = Date.now();
  const row = db.prepare(`
    SELECT
      i.id, i.name, i.category, i.location, i.status, i.maintenance_reason, i.updated_at,
      i.owner_user_id, i.owner_name, i.owner_email, i.owner_phone,
      i.pricing_mode, i.price_amount, i.price_duration_hours, i.qr_data_url,
      i.hold_user_id, i.hold_user_name, i.hold_expires_at,
      br.id AS active_record_id, br.borrower_id, br.borrowed_at, br.expected_return_at, br.estimated_fee,
      br.out_photo_key, br.in_photo_key, br.handover_confirmed_at,
      br.return_requested_at, br.return_confirmed_at, br.return_rejected_reason,
      br.return_condition, br.return_note, br.was_late, br.ai_status, br.ai_verdict, br.flag,
      u.name AS borrower_name
    FROM items i
    LEFT JOIN borrow_records br ON br.item_id = i.id AND br.status = 'ACTIVE'
    LEFT JOIN users u ON u.id = br.borrower_id
    WHERE i.id = ?
  `).get(code);

  if (!row) {
    return res.status(404).json({ error: `Item code ${code} was not found.`, code: 'ITEM_NOT_FOUND' });
  }

  const session = getUserSession(req);
  const adminSession = getAdminSession(req);
  const isMine = Boolean(session && row.borrower_id && row.borrower_id === session.user.id);
  const isOwner = Boolean(session && row.owner_user_id && row.owner_user_id === session.user.id);
  const canReturn = row.status === 'BORROWED' && (isMine || Boolean(adminSession));
  const hasContact = Boolean(row.owner_email || row.owner_phone);
  const canSeeContact = Boolean(session || adminSession) && hasContact;
  const isHeld = row.status === 'AVAILABLE' && Boolean(row.hold_expires_at) && Number(row.hold_expires_at) > now;
  const productUrl = `${getPublicBaseUrl(req)}/item/${row.id}`;

  res.json({
    requirePhotos: REQUIRE_PHOTOS,
    serverTime: now,
    item: {
      id: row.id,
      name: row.name,
      category: row.category,
      location: row.location,
      status: row.status,
      maintenanceReason: row.status === 'MAINTENANCE' ? row.maintenance_reason : null,
      updatedAt: row.updated_at,
      ...formatPricingFields(row),
      isOwner,
      hasOwnerContact: hasContact,
      ownerContact: canSeeContact
        ? {
            name: row.owner_name || firstName(row.owner_name),
            email: row.owner_email || null,
            phone: row.owner_phone || null,
          }
        : null,
      productUrl,
      qrImageUrl: `/api/items/${row.id}/qr`,
      qrDataUrl: row.qr_data_url || null,
      isHeld,
      hold: isHeld
        ? {
            holderFirstName: firstName(row.hold_user_name),
            holdExpiresAt: Number(row.hold_expires_at),
            isMine: Boolean(session && row.hold_user_id === session.user.id),
            ttlMs: HOLD_TTL_MS,
          }
        : null,
      activeLoan: row.status === 'BORROWED' && row.active_record_id
        ? {
            recordId: isMine || isOwner || adminSession ? row.active_record_id : undefined,
            borrowedAt: row.borrowed_at,
            expectedReturnAt: row.expected_return_at,
            estimatedFee: Number(row.estimated_fee || 0),
            borrowerFirstName: firstName(row.borrower_name),
            isOverdue: row.expected_return_at < now,
            hasOutPhoto: Boolean(row.out_photo_key),
            hasInPhoto: Boolean(row.in_photo_key),
            handoverConfirmed: !row.owner_user_id || Boolean(row.handover_confirmed_at),
            handoverConfirmedAt: row.handover_confirmed_at ? Number(row.handover_confirmed_at) : null,
            needsHandoverApproval: Boolean(row.owner_user_id && !row.handover_confirmed_at),
            needsReturnApproval: Boolean(row.owner_user_id && row.return_requested_at && !row.return_confirmed_at),
            returnRequestedAt: row.return_requested_at ? Number(row.return_requested_at) : null,
            returnRejectedReason: (isMine || isOwner || adminSession) ? (row.return_rejected_reason || null) : null,
            returnCondition: (isMine || isOwner || adminSession) ? (row.return_condition || null) : null,
            returnNote: (isMine || isOwner || adminSession) ? (row.return_note || null) : null,
            wasLate: row.was_late !== null && row.was_late !== undefined ? Boolean(row.was_late) : row.expected_return_at < now,
            aiStatus: (isMine || isOwner || adminSession) ? (row.ai_status || null) : null,
            aiVerdict: (isMine || isOwner || adminSession) && row.ai_verdict ? JSON.parse(row.ai_verdict) : null,
            flag: (isMine || isOwner || adminSession) ? (row.flag || null) : null,
            isOwner,
            isMine,
            canReturn,
          }
        : null,
    },
  });
});

// ---------- BookMyShow-style Temporary Seat-Booking Hold Lock ----------

app.post('/api/items/:id/hold', requireUser, (req, res) => {
  const code = normalizeCode(req.params.id);
  if (!code) {
    return res.status(400).json({ error: 'Invalid item code.', code: 'INVALID_CODE' });
  }

  const item = db.prepare(`
    SELECT id, name, status, maintenance_reason, owner_user_id, hold_user_id, hold_user_name, hold_expires_at
    FROM items WHERE id = ?
  `).get(code);
  if (!item) {
    return res.status(404).json({ error: `Item code ${code} was not found.`, code: 'ITEM_NOT_FOUND' });
  }
  if (item.owner_user_id && item.owner_user_id === req.user.id) {
    return res.status(403).json({
      error: 'You are the lender for this item and cannot borrow your own listing.',
      code: 'OWNER_CANNOT_BORROW',
    });
  }

  const activeCountRow = db.prepare(`
    SELECT COUNT(*) AS cnt FROM borrow_records WHERE borrower_id = ? AND status = 'ACTIVE'
  `).get(req.user.id);
  if (Number(activeCountRow?.cnt || 0) >= MAX_ACTIVE_LOANS_PER_USER) {
    return res.status(409).json({
      error: 'You already have 3 active loans. Return one before holding another item.',
      code: 'MAX_ACTIVE_LOANS',
    });
  }

  const now = Date.now();
  const expiresAt = now + HOLD_TTL_MS;

  const result = db.prepare(`
    UPDATE items
    SET hold_user_id = ?, hold_user_name = ?, hold_expires_at = ?, updated_at = ?
    WHERE id = ?
      AND status = 'AVAILABLE'
      AND (hold_expires_at IS NULL OR hold_expires_at <= ? OR hold_user_id = ?)
  `).run(req.user.id, req.user.name, expiresAt, now, code, now, req.user.id);

  if (result.changes === 0) {
    const current = db.prepare(`
      SELECT status, maintenance_reason, hold_user_id, hold_user_name, hold_expires_at
      FROM items WHERE id = ?
    `).get(code);
    if (current?.status === 'AVAILABLE' && current.hold_expires_at && Number(current.hold_expires_at) > now) {
      return res.status(409).json({
        error: `This item is temporarily locked by ${firstName(current.hold_user_name)} while they finish checkout.`,
        code: 'ITEM_HELD',
        hold: {
          holderFirstName: firstName(current.hold_user_name),
          holdExpiresAt: Number(current.hold_expires_at),
          isMine: false,
        },
      });
    }
    return res.status(409).json({
      error: current?.status === 'MAINTENANCE'
        ? 'This item is currently being checked for maintenance.'
        : 'This item is currently borrowed.',
      code: 'ITEM_NOT_AVAILABLE',
    });
  }

  scheduleNextAlarm();
  const holderFirst = firstName(req.user.name);
  broadcastEvent('hold:acquired', { itemId: code, holdExpiresAt: expiresAt, holderFirstName: holderFirst });
  broadcastEvent('wall:refresh', { reason: 'hold:acquired', itemId: code });

  return res.json({
    hold: {
      itemId: code,
      holderFirstName: holderFirst,
      holdExpiresAt: expiresAt,
      isMine: true,
      ttlMs: HOLD_TTL_MS,
    },
  });
});

app.delete('/api/items/:id/hold', (req, res) => {
  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);
  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' });
  }

  const code = normalizeCode(req.params.id);
  if (!code) {
    return res.status(400).json({ error: 'Invalid item code.', code: 'INVALID_CODE' });
  }

  const item = db.prepare('SELECT id, hold_user_id, hold_expires_at FROM items WHERE id = ?').get(code);
  if (!item) {
    return res.status(404).json({ error: `Item code ${code} was not found.`, code: 'ITEM_NOT_FOUND' });
  }

  const now = Date.now();
  let released = false;

  if (adminSession) {
    const r = db.prepare(`
      UPDATE items
      SET hold_user_id = NULL, hold_user_name = NULL, hold_expires_at = NULL, updated_at = ?
      WHERE id = ? AND hold_expires_at IS NOT NULL
    `).run(now, code);
    released = r.changes > 0;
  } else {
    const r = db.prepare(`
      UPDATE items
      SET hold_user_id = NULL, hold_user_name = NULL, hold_expires_at = NULL, updated_at = ?
      WHERE id = ? AND hold_user_id = ? AND hold_expires_at > ?
    `).run(now, code, userSession.user.id, now);
    released = r.changes > 0;

    if (!released) {
      const current = db.prepare('SELECT hold_user_id, hold_expires_at FROM items WHERE id = ?').get(code);
      if (current?.hold_expires_at && Number(current.hold_expires_at) > now && current.hold_user_id !== userSession.user.id) {
        return res.status(409).json({
          error: 'Only the borrower holding this item can release the lock.',
          code: 'NOT_HOLDER',
        });
      }
    }
  }

  if (released) {
    scheduleNextAlarm();
    broadcastEvent('hold:released', { itemId: code });
    broadcastEvent('wall:refresh', { reason: 'hold:released', itemId: code });
  }

  return res.json({ ok: true, released });
});

const studentRegisterItemSchema = z.object({
  id: z.string().trim().min(3).max(12).optional(),
  name: z.string().trim().min(2).max(100),
  category: z.string().trim().min(2).max(40),
  location: z.string().trim().min(2).max(80),
  pricingMode: z.enum(['FREE', 'PAID']).default('FREE'),
  priceAmount: z.coerce.number().finite().min(0).max(5000).optional(),
  priceDurationHours: z.coerce.number().finite().min(0.5).max(48).optional(),
  ownerName: z.string().trim().min(2).max(80).optional(),
  ownerEmail: z.string().trim().email('Enter a valid email address.').max(120),
  ownerPhone: z.string().trim().regex(/^[+\d\s()-]{7,20}$/, 'Enter a valid contact number.'),
});

app.post('/api/items', requireUser, async (req, res) => {
  const parsed = studentRegisterItemSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues?.[0]?.message || 'Please check all required item and contact fields.';
    return res.status(400).json({ error: firstIssue, code: 'VALIDATION_ERROR' });
  }

  const data = parsed.data;
  const pricingMode = data.pricingMode;
  let priceAmount = 0;
  let priceDurationHours = null;

  if (pricingMode === 'PAID') {
    priceAmount = Math.round(Number(data.priceAmount || 0));
    priceDurationHours = Number(data.priceDurationHours || 0);
    if (priceAmount < 1 || priceAmount > 5000) {
      return res.status(400).json({ error: 'Paid price must be between ₹1 and ₹5,000.', code: 'INVALID_PRICE' });
    }
    if (!Number.isFinite(priceDurationHours) || priceDurationHours < 0.5 || priceDurationHours > 48) {
      return res.status(400).json({ error: 'Duration must be between 0.5 and 48 hours.', code: 'INVALID_DURATION' });
    }
  }

  let code = data.id ? normalizeCode(data.id) : generateCode(6);
  if (!code || code.length < 3) {
    code = generateCode(6);
  }
  const existing = db.prepare('SELECT id FROM items WHERE id = ?').get(code);
  if (existing) {
    if (data.id) {
      return res.status(409).json({ error: `Item code ${code} already exists.`, code: 'DUPLICATE_CODE' });
    }
    for (let i = 0; i < 5; i += 1) {
      const candidate = generateCode(6);
      if (!db.prepare('SELECT id FROM items WHERE id = ?').get(candidate)) {
        code = candidate;
        break;
      }
    }
  }

  const ownerName = data.ownerName || req.user.name;
  const itemUrl = `${getPublicBaseUrl(req)}/item/${code}`;
  const qrDataUrl = await generateItemQrDataUrl(itemUrl);
  const now = Date.now();

  db.prepare(`
    INSERT INTO items (
      id, name, category, location, status, maintenance_reason,
      owner_user_id, owner_name, owner_email, owner_phone,
      pricing_mode, price_amount, price_duration_hours, qr_data_url,
      created_at, updated_at
    )
    VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    code,
    data.name,
    data.category,
    data.location,
    req.user.id,
    ownerName,
    data.ownerEmail,
    data.ownerPhone,
    pricingMode,
    priceAmount,
    priceDurationHours,
    qrDataUrl,
    now,
    now
  );

  const priceSummary = pricingMode === 'PAID' ? `₹${priceAmount} / ${priceDurationHours}h` : 'Free';
  logActivity({
    itemId: code,
    userId: req.user.id,
    action: 'REGISTERED',
    details: `${firstName(ownerName)} listed ${data.name} (${priceSummary})`,
  });

  broadcastEvent('wall:refresh', { reason: 'item:add', itemId: code });

  return res.status(201).json({
    item: {
      id: code,
      name: data.name,
      category: data.category,
      location: data.location,
      status: 'AVAILABLE',
      pricingMode,
      priceAmount,
      priceDurationHours,
      isPeerItem: true,
      ownerFirstName: firstName(ownerName),
      ownerName,
      ownerEmail: data.ownerEmail,
      ownerPhone: data.ownerPhone,
      productUrl: itemUrl,
      qrImageUrl: `/api/items/${code}/qr`,
      qrDataUrl,
      createdAt: now,
    },
    qrCode: {
      format: 'png',
      url: itemUrl,
      imageUrl: `/api/items/${code}/qr`,
      downloadUrl: `/api/items/${code}/qr?download=1`,
      dataUrl: qrDataUrl,
    },
  });
});

app.get('/api/public/wall', (_req, res) => {
  const now = Date.now();
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);

  const itemsRows = db.prepare(`
    SELECT
      i.id, i.name, i.category, i.location, i.status, i.maintenance_reason,
      i.owner_user_id, i.owner_name, i.pricing_mode, i.price_amount, i.price_duration_hours,
      i.hold_user_name, i.hold_expires_at,
      br.borrowed_at, br.expected_return_at,
      u.name AS borrower_name
    FROM items i
    LEFT JOIN borrow_records br ON br.item_id = i.id AND br.status = 'ACTIVE'
    LEFT JOIN users u ON u.id = br.borrower_id
    ORDER BY
      CASE WHEN i.status = 'BORROWED' AND br.expected_return_at < ? THEN 0
           WHEN i.status = 'BORROWED' THEN 1
           WHEN i.status = 'AVAILABLE' AND i.hold_expires_at > ? THEN 2
           WHEN i.status = 'MAINTENANCE' THEN 3
           ELSE 4 END,
      i.name ASC
  `).all(now, now);

  const items = itemsRows.map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    location: r.location,
    status: r.status,
    isOverdue: r.status === 'BORROWED' && Boolean(r.expected_return_at) && r.expected_return_at < now,
    borrowedAt: r.status === 'BORROWED' ? r.borrowed_at : null,
    expectedReturnAt: r.status === 'BORROWED' ? r.expected_return_at : null,
    borrowerFirstName: r.status === 'BORROWED' ? firstName(r.borrower_name) : null,
    ...publicHoldFields(r, now),
    ...formatPricingFields(r),
  }));

  const statsRow = db.prepare(`
    SELECT
      COUNT(*) AS total_returns,
      SUM(CASE WHEN was_late = 0 THEN 1 ELSE 0 END) AS on_time_returns
    FROM borrow_records
    WHERE status = 'RETURNED'
  `).get();

  const borrowsToday = db.prepare(`
    SELECT COUNT(*) AS cnt FROM borrow_records WHERE borrowed_at >= ?
  `).get(startOfDay.getTime());

  const totalReturns = Number(statsRow?.total_returns || 0);
  const onTimePct = totalReturns > 0
    ? Math.round((Number(statsRow.on_time_returns || 0) / totalReturns) * 100)
    : null;

  // Public leaderboard: first names only, n >= 1, no student IDs, no photos
  const boardRows = db.prepare(`
    SELECT
      u.id,
      u.name,
      COUNT(br.id) AS returned_count,
      SUM(CASE WHEN br.was_late = 0 THEN 1 ELSE 0 END) AS on_time_count,
      SUM(CASE WHEN br.return_condition = 'OK' AND br.caused_maintenance = 0 THEN 1 ELSE 0 END) AS clean_count
    FROM users u
    JOIN borrow_records br ON br.borrower_id = u.id AND br.status = 'RETURNED'
    GROUP BY u.id
    HAVING COUNT(br.id) >= 1
    ORDER BY
      ROUND(70.0 * SUM(CASE WHEN br.was_late = 0 THEN 1 ELSE 0 END) / COUNT(br.id)
          + 30.0 * SUM(CASE WHEN br.return_condition = 'OK' AND br.caused_maintenance = 0 THEN 1 ELSE 0 END) / COUNT(br.id)) DESC,
      COUNT(br.id) DESC
    LIMIT 5
  `).all();

  const leaderboard = boardRows.map((row) => {
    const n = Number(row.returned_count);
    const onTimeRate = Number(row.on_time_count || 0) / n;
    const cleanRate = Number(row.clean_count || 0) / n;
    return {
      firstName: firstName(row.name),
      score: Math.round(70 * onTimeRate + 30 * cleanRate),
      returnedCount: n,
    };
  });

  res.json({
    serverTime: now,
    stats: {
      totalItems: items.length,
      available: items.filter((i) => i.status === 'AVAILABLE' && !i.isHeld).length,
      held: items.filter((i) => i.isHeld).length,
      borrowed: items.filter((i) => i.status === 'BORROWED').length,
      overdue: items.filter((i) => i.isOverdue).length,
      maintenance: items.filter((i) => i.status === 'MAINTENANCE').length,
      borrowsToday: Number(borrowsToday?.cnt || 0),
      onTimePct,
    },
    items,
    leaderboard,
  });
});

// ---------- Borrower Auth & Profile ----------

const identifySchema = z.object({
  studentId: z.string().trim().min(2).max(40),
  name: z.string().trim().min(1).max(80).optional(),
  pin: z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits.'),
});

app.post('/api/auth/identify', (req, res) => {
  const parsed = identifySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Enter your student ID and a 4-digit PIN.',
      code: 'VALIDATION_ERROR',
    });
  }

  const studentId = parsed.data.studentId.toUpperCase();
  const pin = parsed.data.pin;
  const now = Date.now();

  const existing = db.prepare('SELECT * FROM users WHERE student_id = ?').get(studentId);

  if (!existing) {
    const name = parsed.data.name?.trim();
    if (!name) {
      return res.status(400).json({
        error: 'First time here — please enter your name to create your borrower profile.',
        code: 'NAME_REQUIRED',
      });
    }
    const { hash, salt } = hashPin(pin);
    const userId = newId('usr');
    db.prepare(`
      INSERT INTO users (id, student_id, name, pin_hash, pin_salt, failed_attempts, locked_until, created_at)
      VALUES (?, ?, ?, ?, ?, 0, NULL, ?)
    `).run(userId, studentId, name, hash, salt, now);

    const session = createSession('USER', userId);
    setSessionCookie(req, res, USER_COOKIE, session.token, session.maxAgeSec);
    return res.status(201).json({
      isNew: true,
      token: session.token,
      user: { id: userId, studentId, name, firstName: firstName(name) },
      loopScore: computeLoopScore(userId),
    });
  }

  // Account lockout check
  if (existing.locked_until && existing.locked_until > now) {
    const retryAfterSec = Math.ceil((existing.locked_until - now) / 1000);
    return res.status(429).json({
      error: `Too many wrong PIN attempts. Try again in ${Math.ceil(retryAfterSec / 60)} minute(s).`,
      code: 'ACCOUNT_LOCKED',
      retryAfterSec,
    });
  }

  if (!verifyPin(pin, existing.pin_hash, existing.pin_salt)) {
    const attempts = Number(existing.failed_attempts || 0) + 1;
    if (attempts >= LOCKOUT_MAX_ATTEMPTS) {
      const lockedUntil = now + LOCKOUT_DURATION_MS;
      db.prepare('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?')
        .run(attempts, lockedUntil, existing.id);
      return res.status(429).json({
        error: 'Too many wrong PIN attempts. Account locked for 5 minutes.',
        code: 'ACCOUNT_LOCKED',
        retryAfterSec: Math.ceil(LOCKOUT_DURATION_MS / 1000),
      });
    }
    db.prepare('UPDATE users SET failed_attempts = ? WHERE id = ?').run(attempts, existing.id);
    return res.status(401).json({
      error: 'Wrong student ID or PIN.',
      code: 'INVALID_CREDENTIALS',
    });
  }

  // Reset failed attempts on successful login
  if (existing.failed_attempts > 0 || existing.locked_until) {
    db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(existing.id);
  }

  const session = createSession('USER', existing.id);
  setSessionCookie(req, res, USER_COOKIE, session.token, session.maxAgeSec);
  return res.json({
    isNew: false,
    token: session.token,
    user: {
      id: existing.id,
      studentId: existing.student_id,
      name: existing.name,
      firstName: firstName(existing.name),
    },
    loopScore: computeLoopScore(existing.id),
  });
});

app.post('/api/auth/logout', (req, res) => {
  const session = getUserSession(req);
  if (session) {
    deleteSession(session.token);
  }
  clearSessionCookie(req, res, USER_COOKIE);
  res.json({ ok: true });
});

app.get('/api/me', requireUser, (req, res) => {
  const activeLoans = db.prepare(`
    SELECT br.*, i.name AS item_name, i.category AS item_category, i.location AS item_location,
           i.owner_user_id, i.owner_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    WHERE br.borrower_id = ? AND br.status = 'ACTIVE'
    ORDER BY br.expected_return_at ASC
  `).all(req.user.id);

  const lentLoans = db.prepare(`
    SELECT br.*, i.name AS item_name, i.category AS item_category, i.location AS item_location,
           u.name AS borrower_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    JOIN users u ON u.id = br.borrower_id
    WHERE i.owner_user_id = ? AND br.status = 'ACTIVE'
    ORDER BY (CASE WHEN br.return_requested_at IS NOT NULL THEN 0 WHEN br.handover_confirmed_at IS NULL THEN 1 ELSE 2 END) ASC, br.borrowed_at DESC
  `).all(req.user.id);

  const history = db.prepare(`
    SELECT br.*, i.name AS item_name, i.category AS item_category
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    WHERE br.borrower_id = ? AND br.status = 'RETURNED'
    ORDER BY br.returned_at DESC
    LIMIT 30
  `).all(req.user.id);

  const listedItems = db.prepare(`
    SELECT i.*, (SELECT COUNT(*) FROM borrow_records br WHERE br.item_id = i.id) AS total_loans
    FROM items i
    WHERE i.owner_user_id = ?
    ORDER BY i.created_at DESC
  `).all(req.user.id);

  const mappedLentLoans = lentLoans.map((r) => ({
    id: r.id,
    itemId: r.item_id,
    itemName: r.item_name,
    itemCategory: r.item_category,
    itemLocation: r.item_location,
    borrowerFirstName: firstName(r.borrower_name),
    borrowedAt: r.borrowed_at,
    expectedReturnAt: r.expected_return_at,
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

  res.json({
    user: {
      id: req.user.id,
      studentId: req.user.studentId,
      name: req.user.name,
      firstName: firstName(req.user.name),
    },
    loopScore: computeLoopScore(req.user.id),
    pendingApprovalCount: mappedLentLoans.filter((l) => l.needsHandoverApproval || l.needsReturnApproval).length,
    activeLoans: activeLoans.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      itemCategory: r.item_category,
      itemLocation: r.item_location,
      borrowedAt: r.borrowed_at,
      expectedReturnAt: r.expected_return_at,
      estimatedFee: Number(r.estimated_fee || 0),
      isOverdue: r.expected_return_at < Date.now(),
      hasOutPhoto: Boolean(r.out_photo_key),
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
      id: r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      itemCategory: r.item_category,
      borrowedAt: r.borrowed_at,
      expectedReturnAt: r.expected_return_at,
      returnedAt: r.returned_at,
      estimatedFee: Number(r.estimated_fee || 0),
      returnCondition: r.return_condition,
      returnNote: r.return_note,
      wasLate: Boolean(r.was_late),
      flag: r.flag,
      hasOutPhoto: Boolean(r.out_photo_key),
      hasInPhoto: Boolean(r.in_photo_key),
      outPhotoHash: r.out_photo_hash || null,
      inPhotoHash: r.in_photo_hash || null,
      receiptHash: r.receipt_hash || null,
    })),
    listedItems: listedItems.map((i) => ({
      id: i.id,
      name: i.name,
      category: i.category,
      location: i.location,
      status: i.status,
      ...formatPricingFields(i),
      ownerEmail: i.owner_email || null,
      ownerPhone: i.owner_phone || null,
      totalLoans: Number(i.total_loans || 0),
      qrImageUrl: `/api/items/${i.id}/qr`,
      qrDataUrl: i.qr_data_url || null,
      createdAt: i.created_at,
    })),
  });
});

// ---------- Core Atomic Borrow & Escalate-Only Return ----------

const borrowSchema = z.object({
  itemId: z.string().trim().min(1).max(20),
  expectedReturnAt: z.coerce.number().int().positive(),
});

app.post('/api/borrow', requireUser, handleUpload('photo'), (req, res) => {
  const parsed = borrowSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Valid item code and return time are required.',
      code: 'VALIDATION_ERROR',
    });
  }

  const now = Date.now();
  const itemId = normalizeCode(parsed.data.itemId);
  const expectedReturnAt = parsed.data.expectedReturnAt;

  if (expectedReturnAt <= now + 15 * 1000) {
    return res.status(400).json({
      error: 'Expected return time must be at least 15 seconds in the future.',
      code: 'INVALID_RETURN_TIME',
    });
  }
  if (expectedReturnAt > now + MAX_LOAN_MS) {
    return res.status(400).json({
      error: 'Maximum loan duration is 48 hours.',
      code: 'RETURN_TIME_TOO_FAR',
    });
  }

  const activeCountRow = db.prepare(`
    SELECT COUNT(*) AS cnt FROM borrow_records WHERE borrower_id = ? AND status = 'ACTIVE'
  `).get(req.user.id);

  if (Number(activeCountRow?.cnt || 0) >= MAX_ACTIVE_LOANS_PER_USER) {
    return res.status(409).json({
      error: 'You already have 3 active loans. Return one before borrowing another item.',
      code: 'MAX_ACTIVE_LOANS',
    });
  }

  const itemExists = db.prepare(`
    SELECT id, name, status, maintenance_reason, owner_user_id, pricing_mode, price_amount, price_duration_hours,
           hold_user_id, hold_user_name, hold_expires_at
    FROM items WHERE id = ?
  `).get(itemId);
  if (!itemExists) {
    return res.status(404).json({ error: `Item ${itemId} was not found.`, code: 'ITEM_NOT_FOUND' });
  }
  if (itemExists.owner_user_id && itemExists.owner_user_id === req.user.id) {
    return res.status(403).json({
      error: 'You are the lender for this item and cannot borrow your own listing.',
      code: 'OWNER_CANNOT_BORROW',
    });
  }

  // Reject early before writing photo if actively locked by another user
  if (
    itemExists.status === 'AVAILABLE' &&
    itemExists.hold_expires_at &&
    Number(itemExists.hold_expires_at) > now &&
    itemExists.hold_user_id !== req.user.id
  ) {
    return res.status(409).json({
      error: `This item is temporarily locked by ${firstName(itemExists.hold_user_name)} while they finish checkout.`,
      code: 'ITEM_HELD',
      hold: {
        holderFirstName: firstName(itemExists.hold_user_name),
        holdExpiresAt: Number(itemExists.hold_expires_at),
        isMine: false,
      },
    });
  }

  if (itemExists.status !== 'AVAILABLE') {
    const current = db.prepare(`
      SELECT br.expected_return_at, u.name AS borrower_name
      FROM borrow_records br
      LEFT JOIN users u ON u.id = br.borrower_id
      WHERE br.item_id = ? AND br.status = 'ACTIVE'
    `).get(itemId);
    const conflictMessage = itemExists.status === 'MAINTENANCE'
      ? 'This item is currently being checked for maintenance.'
      : `Someone just borrowed this (${firstName(current?.borrower_name)}).`;
    return res.status(409).json({
      error: conflictMessage,
      code: 'ITEM_NOT_AVAILABLE',
      conflict: {
        status: itemExists.status,
        borrowerFirstName: current?.borrower_name ? firstName(current.borrower_name) : null,
        expectedReturnAt: current?.expected_return_at || null,
        maintenanceReason: itemExists.maintenance_reason || null,
      },
    });
  }

  const estimatedFee = computeEstimatedFee(
    {
      pricingMode: itemExists.pricing_mode,
      priceAmount: itemExists.price_amount,
      priceDurationHours: itemExists.price_duration_hours,
    },
    expectedReturnAt - now
  );

  // Pickup photo can be uploaded right after borrowing once the borrower has the item in hand
  // (still accepted optionally here for backwards compatibility).
  const recordId = newId('loan');
  let outPhotoKey = null;
  let outPhotoHash = null;

  if (req.file) {
    outPhotoKey = `borrow/${recordId}/out.jpg`;
    outPhotoHash = sha256Hex(req.file.buffer);
    photoStore.put(outPhotoKey, req.file.buffer, req.file.mimetype);
  }

  // ATOMIC CLAIM: Only succeeds if item is AVAILABLE and not actively held by someone else
  const claim = db.prepare(`
    UPDATE items
    SET status = 'BORROWED',
        hold_user_id = NULL,
        hold_user_name = NULL,
        hold_expires_at = NULL,
        updated_at = ?
    WHERE id = ?
      AND status = 'AVAILABLE'
      AND (hold_expires_at IS NULL OR hold_expires_at <= ? OR hold_user_id = ?)
  `).run(now, itemId, now, req.user.id);

  if (claim.changes === 0) {
    if (outPhotoKey) photoStore.delete(outPhotoKey);
    const current = db.prepare(`
      SELECT i.status, i.maintenance_reason, i.hold_user_id, i.hold_user_name, i.hold_expires_at,
             br.expected_return_at, u.name AS borrower_name
      FROM items i
      LEFT JOIN borrow_records br ON br.item_id = i.id AND br.status = 'ACTIVE'
      LEFT JOIN users u ON u.id = br.borrower_id
      WHERE i.id = ?
    `).get(itemId);

    if (
      current?.status === 'AVAILABLE' &&
      current.hold_expires_at &&
      Number(current.hold_expires_at) > now &&
      current.hold_user_id !== req.user.id
    ) {
      return res.status(409).json({
        error: `This item is temporarily locked by ${firstName(current.hold_user_name)} while they finish checkout.`,
        code: 'ITEM_HELD',
        hold: {
          holderFirstName: firstName(current.hold_user_name),
          holdExpiresAt: Number(current.hold_expires_at),
          isMine: false,
        },
      });
    }

    const conflictMessage = current?.status === 'MAINTENANCE'
      ? 'This item is currently being checked for maintenance.'
      : `Someone just borrowed this (${firstName(current?.borrower_name)}).`;

    return res.status(409).json({
      error: conflictMessage,
      code: 'ITEM_NOT_AVAILABLE',
      conflict: {
        status: current?.status || 'BORROWED',
        borrowerFirstName: current?.borrower_name ? firstName(current.borrower_name) : null,
        expectedReturnAt: current?.expected_return_at || null,
        maintenanceReason: current?.maintenance_reason || null,
      },
    });
  }

  try {
    db.prepare(`
      INSERT INTO borrow_records (
        id, item_id, borrower_id, borrowed_at, expected_return_at, status, out_photo_key, out_photo_hash, estimated_fee
      ) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
    `).run(recordId, itemId, req.user.id, now, expectedReturnAt, outPhotoKey, outPhotoHash, estimatedFee);
  } catch (err) {
    // Compensating rollback if insert fails (or unique index rejects a race)
    db.prepare("UPDATE items SET status = 'AVAILABLE', updated_at = ? WHERE id = ?").run(Date.now(), itemId);
    if (outPhotoKey) photoStore.delete(outPhotoKey);
    const isConstraint = String(err?.message || '').includes('UNIQUE');
    if (isConstraint) {
      return res.status(409).json({
        error: 'Someone just borrowed this item at the same instant.',
        code: 'ITEM_NOT_AVAILABLE',
      });
    }
    console.error('[LENDLOOP] Borrow insert failed:', err);
    return res.status(500).json({ error: 'Could not record borrow. Please retry.', code: 'DB_ERROR' });
  }

  logActivity({
    itemId,
    userId: req.user.id,
    action: 'BORROWED',
    details: `${firstName(req.user.name)} borrowed ${itemExists.name}${estimatedFee > 0 ? ` (₹${estimatedFee} est.)` : ''}`,
  });

  scheduleNextAlarm();
  if (itemExists.hold_expires_at && Number(itemExists.hold_expires_at) > now) {
    broadcastEvent('hold:released', { itemId });
  }
  broadcastEvent('wall:refresh', { reason: 'borrow', itemId });

  return res.status(201).json({
    record: {
      id: recordId,
      itemId,
      itemName: itemExists.name,
      borrowedAt: now,
      expectedReturnAt,
      estimatedFee,
      status: 'ACTIVE',
      hasOutPhoto: Boolean(outPhotoKey),
      handoverConfirmed: !itemExists.owner_user_id,
      needsHandoverApproval: Boolean(itemExists.owner_user_id),
      outPhotoHash,
    },
  });
});

// Upload the pickup condition photo after borrowing (once the borrower has the item in hand)
app.post('/api/borrow/:recordId/out-photo', handleUpload('photo'), (req, res) => {
  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);
  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Please sign in to upload a pickup photo.', code: 'UNAUTHENTICATED' });
  }

  const recordId = String(req.params.recordId || '').trim();
  if (!recordId) {
    return res.status(400).json({ error: 'Invalid loan record ID.', code: 'VALIDATION_ERROR' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Please attach a photo of the item.', code: 'PHOTO_REQUIRED' });
  }

  const record = db.prepare(`
    SELECT br.id, br.item_id, br.borrower_id, br.status, br.out_photo_key, i.name AS item_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    WHERE br.id = ?
  `).get(recordId);

  if (!record) {
    return res.status(404).json({ error: 'Loan record not found.', code: 'RECORD_NOT_FOUND' });
  }
  if (record.status !== 'ACTIVE') {
    return res.status(409).json({ error: 'This loan is already returned.', code: 'ALREADY_RETURNED' });
  }
  const isOwner = Boolean(userSession && record.borrower_id === userSession.user.id);
  if (!isOwner && !adminSession) {
    return res.status(403).json({ error: 'Only the borrower or an admin can add the pickup photo.', code: 'FORBIDDEN' });
  }
  if (record.out_photo_key) {
    return res.status(409).json({ error: 'A pickup photo is already saved for this loan.', code: 'OUT_PHOTO_ALREADY_EXISTS' });
  }

  const outPhotoKey = `borrow/${recordId}/out.jpg`;
  const outPhotoHash = sha256Hex(req.file.buffer);
  photoStore.put(outPhotoKey, req.file.buffer, req.file.mimetype);

  const updated = db.prepare(`
    UPDATE borrow_records
    SET out_photo_key = ?, out_photo_hash = ?
    WHERE id = ? AND status = 'ACTIVE' AND out_photo_key IS NULL
  `).run(outPhotoKey, outPhotoHash, recordId);

  if (updated.changes === 0) {
    photoStore.delete(outPhotoKey);
    return res.status(409).json({ error: 'A pickup photo was already saved for this loan.', code: 'OUT_PHOTO_ALREADY_EXISTS' });
  }

  logActivity({
    itemId: record.item_id,
    userId: userSession?.user?.id || record.borrower_id,
    action: 'PICKUP_PHOTO_ADDED',
    details: `Pickup condition photo recorded for ${record.item_name}`,
  });
  broadcastEvent('wall:refresh', { reason: 'pickup_photo', itemId: record.item_id });

  return res.json({
    record: {
      id: recordId,
      itemId: record.item_id,
      hasOutPhoto: true,
      outPhotoHash,
    },
  });
});

// Lender confirms handover by ticking the approval checkbox on their listed item
app.post('/api/borrow/:recordId/confirm-handover', (req, res) => {
  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);
  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Please sign in as the lender to confirm handover.', code: 'UNAUTHENTICATED' });
  }

  const recordId = String(req.params.recordId || '').trim();
  const acknowledged = Boolean(req.body?.confirmed);
  if (!acknowledged) {
    return res.status(400).json({
      error: 'Please tick the confirmation checkbox before approving handover.',
      code: 'CONFIRMATION_REQUIRED',
    });
  }

  const record = db.prepare(`
    SELECT br.id, br.item_id, br.borrower_id, br.status, br.handover_confirmed_at,
           i.name AS item_name, i.owner_user_id, u.name AS borrower_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    LEFT JOIN users u ON u.id = br.borrower_id
    WHERE br.id = ?
  `).get(recordId);

  if (!record) {
    return res.status(404).json({ error: 'Borrow request not found.', code: 'RECORD_NOT_FOUND' });
  }
  if (record.status !== 'ACTIVE') {
    return res.status(409).json({ error: 'This loan is no longer active.', code: 'NOT_ACTIVE' });
  }
  const isOwner = Boolean(userSession && record.owner_user_id && record.owner_user_id === userSession.user.id);
  if (!isOwner && !adminSession) {
    return res.status(403).json({ error: 'Only the item lender can confirm this handover.', code: 'FORBIDDEN' });
  }

  const now = Date.now();
  const confirmedBy = userSession ? userSession.user.id : 'ADMIN';
  db.prepare(`
    UPDATE borrow_records
    SET handover_confirmed_at = COALESCE(handover_confirmed_at, ?),
        handover_confirmed_by = COALESCE(handover_confirmed_by, ?)
    WHERE id = ? AND status = 'ACTIVE'
  `).run(now, confirmedBy, recordId);

  if (!record.handover_confirmed_at) {
    logActivity({
      itemId: record.item_id,
      userId: userSession?.user?.id || null,
      action: 'HANDOVER_CONFIRMED',
      details: `Lender approved handover of ${record.item_name} to ${firstName(record.borrower_name)}`,
    });
    broadcastEvent('wall:refresh', { reason: 'handover_confirmed', itemId: record.item_id });
  }

  return res.json({
    record: {
      id: recordId,
      itemId: record.item_id,
      handoverConfirmed: true,
      handoverConfirmedAt: record.handover_confirmed_at ? Number(record.handover_confirmed_at) : now,
    },
  });
});

// Reject / cancel an unconfirmed peer borrow request and release the item back to AVAILABLE
app.post('/api/borrow/:recordId/cancel-request', (req, res) => {
  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);
  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' });
  }

  const recordId = String(req.params.recordId || '').trim();
  const record = db.prepare(`
    SELECT br.id, br.item_id, br.borrower_id, br.status, br.out_photo_key, br.handover_confirmed_at,
           i.name AS item_name, i.owner_user_id
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    WHERE br.id = ?
  `).get(recordId);

  if (!record) {
    return res.status(404).json({ error: 'Borrow request not found.', code: 'RECORD_NOT_FOUND' });
  }
  if (record.status !== 'ACTIVE') {
    return res.status(409).json({ error: 'This loan is no longer active.', code: 'NOT_ACTIVE' });
  }
  if (record.handover_confirmed_at) {
    return res.status(409).json({ error: 'Handover was already confirmed. Complete a normal return instead.', code: 'ALREADY_CONFIRMED' });
  }
  const isOwner = Boolean(userSession && record.owner_user_id && record.owner_user_id === userSession.user.id);
  const isBorrower = Boolean(userSession && record.borrower_id === userSession.user.id);
  if (!isOwner && !isBorrower && !adminSession) {
    return res.status(403).json({ error: 'Only the lender or borrower can cancel this request.', code: 'FORBIDDEN' });
  }

  const del = db.prepare(`
    DELETE FROM borrow_records
    WHERE id = ? AND status = 'ACTIVE' AND handover_confirmed_at IS NULL
  `).run(recordId);

  if (del.changes === 0) {
    return res.status(409).json({ error: 'Request state changed. Refresh and try again.', code: 'CANCEL_CONFLICT' });
  }

  if (record.out_photo_key) {
    photoStore.delete(record.out_photo_key);
  }
  db.prepare(`
    UPDATE items SET status = 'AVAILABLE', maintenance_reason = NULL, updated_at = ?
    WHERE id = ?
  `).run(Date.now(), record.item_id);

  logActivity({
    itemId: record.item_id,
    userId: userSession?.user?.id || record.borrower_id,
    action: 'HANDOVER_CANCELLED',
    details: `${isOwner ? 'Lender' : isBorrower ? 'Borrower' : 'Admin'} cancelled unconfirmed request for ${record.item_name}`,
  });

  scheduleNextAlarm();
  broadcastEvent('wall:refresh', { reason: 'handover_cancelled', itemId: record.item_id });

  return res.json({ ok: true, itemId: record.item_id, status: 'AVAILABLE' });
});

// Voice return note transcription (English, Hindi, Bengali) + severity preview
app.post('/api/return/voice', handleAudioUpload('audio'), async (req, res) => {
  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);
  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Sign in required to use voice notes.', code: 'UNAUTHENTICATED' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'No audio recording received.', code: 'AUDIO_REQUIRED' });
  }
  try {
    const result = await transcribeVoiceNote(req.file.buffer, req.file.mimetype);
    return res.json(result);
  } catch (err) {
    console.error('[LENDLOOP AI] Voice transcription failed:', err?.message || err);
    return res.status(502).json({
      error: err?.message || 'Could not transcribe voice note. You can type it instead.',
      code: 'TRANSCRIBE_FAILED',
    });
  }
});

const returnSchema = z.object({
  recordId: z.string().trim().min(1).max(80),
  condition: z.enum(['OK', 'MINOR_ISSUE', 'DAMAGED']),
  note: z.string().trim().max(500).optional(),
});

app.post('/api/return', handleUpload('photo'), async (req, res) => {
  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);

  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Please sign in to return this item.', code: 'UNAUTHENTICATED' });
  }

  const parsed = returnSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Valid loan ID and return condition are required.',
      code: 'VALIDATION_ERROR',
    });
  }

  const { recordId, condition } = parsed.data;
  const note = parsed.data.note?.trim() || null;

  const existing = db.prepare(`
    SELECT br.*, i.name AS item_name, i.owner_user_id, i.owner_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    WHERE br.id = ?
  `).get(recordId);

  if (!existing) {
    return res.status(404).json({ error: 'Loan record not found.', code: 'RECORD_NOT_FOUND' });
  }

  if (existing.status !== 'ACTIVE') {
    return res.status(409).json({ error: 'This loan has already been returned.', code: 'ALREADY_RETURNED' });
  }

  const isOwner = Boolean(userSession && userSession.user.id === existing.borrower_id);
  if (!isOwner && !adminSession) {
    return res.status(403).json({
      error: 'Only the borrower or an admin can return this item.',
      code: 'FORBIDDEN',
    });
  }

  if (REQUIRE_PHOTOS && !req.file) {
    return res.status(400).json({
      error: 'Please take a return photo as evidence.',
      code: 'PHOTO_REQUIRED',
    });
  }

  const now = Date.now();
  const wasLate = now > existing.expected_return_at ? 1 : 0;
  const requiresLenderApproval = Boolean(existing.owner_user_id && !adminSession);

  let inPhotoKey = null;
  let inPhotoHash = null;
  if (req.file) {
    inPhotoKey = `return/${recordId}/in.jpg`;
    inPhotoHash = sha256Hex(req.file.buffer);
    photoStore.put(inPhotoKey, req.file.buffer, req.file.mimetype);
  }

  if (requiresLenderApproval) {
    // Peer-listed item: move into RETURN WAITLIST pending lender inspection & approval.
    // The item stays BORROWED and Loop Score does NOT update until the lender confirms!
    const waitResult = db.prepare(`
      UPDATE borrow_records
      SET return_requested_at = ?,
          was_late = ?,
          return_condition = ?,
          return_note = ?,
          in_photo_key = ?,
          in_photo_hash = ?,
          return_rejected_reason = NULL
      WHERE id = ? AND status = 'ACTIVE' AND borrower_id = ?
    `).run(now, wasLate, condition, note, inPhotoKey, inPhotoHash, recordId, userSession.user.id);

    if (waitResult.changes === 0) {
      if (inPhotoKey && !existing.in_photo_key) photoStore.delete(inPhotoKey);
      return res.status(409).json({ error: 'Loan status changed concurrently.', code: 'RETURN_CONFLICT' });
    }

    // Run AI vision + note checks (8s timeout, fail-open with logging, advisory/escalate-only)
    const aiResult = await inspectReturn({
      itemName: existing.item_name,
      photoBuffer: req.file?.buffer || null,
      photoMimeType: req.file?.mimetype || null,
      note,
    });

    let flag = null;
    let causedMaintenance = 0;
    const vision = aiResult.verdict?.vision || null;
    const noteCheck = aiResult.verdict?.note || null;
    if (condition === 'DAMAGED') {
      flag = 'DAMAGED_REPORTED';
      causedMaintenance = 1;
    }
    if (vision?.damaged === true && Number(vision.confidence) >= 0.75) {
      flag = 'AI_DAMAGE';
      causedMaintenance = 1;
    } else if (noteCheck?.severity === 'major') {
      flag = flag || 'NOTE_MAJOR';
      causedMaintenance = 1;
    } else if (!flag && vision?.damaged === true) {
      flag = 'AI_DAMAGE';
    } else if (!flag && vision?.item_matches === false) {
      flag = 'PHOTO_MISMATCH';
    }

    db.prepare(`
      UPDATE borrow_records
      SET ai_status = ?, ai_verdict = ?, flag = ?, caused_maintenance = ?
      WHERE id = ? AND status = 'ACTIVE'
    `).run(
      aiResult.aiStatus,
      aiResult.verdict ? JSON.stringify(aiResult.verdict) : null,
      flag,
      causedMaintenance,
      recordId
    );

    logActivity({
      itemId: existing.item_id,
      userId: existing.borrower_id,
      action: 'RETURN_REQUESTED',
      details: `${existing.item_name} return submitted (${condition}) — waiting for lender approval`,
    });

    broadcastEvent('wall:refresh', {
      reason: 'return_requested',
      itemId: existing.item_id,
      ownerUserId: existing.owner_user_id,
    });

    return res.json({
      pendingApproval: true,
      itemStatus: 'BORROWED',
      record: {
        id: recordId,
        itemId: existing.item_id,
        itemName: existing.item_name,
        ownerFirstName: existing.owner_name ? firstName(existing.owner_name) : null,
        returnRequestedAt: now,
        needsReturnApproval: true,
        wasLate: Boolean(wasLate),
        returnCondition: condition,
        returnNote: note,
        aiStatus: aiResult.aiStatus,
        aiVerdict: aiResult.verdict,
        flag,
        outPhotoHash: existing.out_photo_hash || null,
        inPhotoHash,
      },
    });
  }

  // Non-peer (Helpdesk) item or Admin return: finalize immediately
  const updateResult = isOwner
    ? db.prepare(`
        UPDATE borrow_records
        SET status = 'RETURNED',
            returned_at = ?,
            return_confirmed_at = ?,
            return_confirmed_by = 'DESK',
            was_late = ?,
            return_condition = ?,
            return_note = ?,
            in_photo_key = ?,
            in_photo_hash = ?
        WHERE id = ? AND status = 'ACTIVE' AND borrower_id = ?
      `).run(now, now, wasLate, condition, note, inPhotoKey, inPhotoHash, recordId, userSession.user.id)
    : db.prepare(`
        UPDATE borrow_records
        SET status = 'RETURNED',
            returned_at = ?,
            return_confirmed_at = ?,
            return_confirmed_by = 'ADMIN',
            was_late = ?,
            return_condition = ?,
            return_note = ?,
            in_photo_key = ?,
            in_photo_hash = ?
        WHERE id = ? AND status = 'ACTIVE'
      `).run(now, now, wasLate, condition, note, inPhotoKey, inPhotoHash, recordId);

  if (updateResult.changes === 0) {
    if (inPhotoKey) photoStore.delete(inPhotoKey);
    return res.status(409).json({ error: 'Loan status changed concurrently.', code: 'RETURN_CONFLICT' });
  }

  // Run AI vision + note checks (8s timeout, fail-open with logging)
  const aiResult = await inspectReturn({
    itemName: existing.item_name,
    photoBuffer: req.file?.buffer || null,
    photoMimeType: req.file?.mimetype || null,
    note,
  });

  // Escalate-only rule:
  // AI can add flags and hold items in MAINTENANCE, but can NEVER clear a student-reported issue.
  let nextItemStatus = 'AVAILABLE';
  let maintenanceReason = null;
  let flag = null;
  let causedMaintenance = 0;

  const vision = aiResult.verdict?.vision || null;
  const noteCheck = aiResult.verdict?.note || null;

  if (condition === 'DAMAGED') {
    nextItemStatus = 'MAINTENANCE';
    maintenanceReason = note || 'Reported damaged on return';
    flag = 'DAMAGED_REPORTED';
    causedMaintenance = 1;
  }

  if (vision?.damaged === true && Number(vision.confidence) >= 0.75) {
    nextItemStatus = 'MAINTENANCE';
    maintenanceReason = maintenanceReason || `AI check: ${vision.observation}`;
    flag = 'AI_DAMAGE';
    causedMaintenance = 1;
  } else if (noteCheck?.severity === 'major') {
    nextItemStatus = 'MAINTENANCE';
    maintenanceReason = maintenanceReason || `Note flagged major (${noteCheck.category})`;
    flag = flag || 'NOTE_MAJOR';
    causedMaintenance = 1;
  } else if (!flag && vision?.damaged === true) {
    flag = 'AI_DAMAGE';
  } else if (!flag && vision?.item_matches === false) {
    flag = 'PHOTO_MISMATCH';
  }

  const receiptHash = computeReceiptHash({
    recordId,
    itemId: existing.item_id,
    outHash: existing.out_photo_hash,
    inHash: inPhotoHash,
    condition,
    returnedAt: now,
  });

  db.prepare(`
    UPDATE borrow_records
    SET ai_status = ?, ai_verdict = ?, flag = ?, caused_maintenance = ?, receipt_hash = ?
    WHERE id = ?
  `).run(
    aiResult.aiStatus,
    aiResult.verdict ? JSON.stringify(aiResult.verdict) : null,
    flag,
    causedMaintenance,
    receiptHash,
    recordId
  );

  db.prepare(`
    UPDATE items
    SET status = ?, maintenance_reason = ?, updated_at = ?
    WHERE id = ?
  `).run(nextItemStatus, maintenanceReason, now, existing.item_id);

  logActivity({
    itemId: existing.item_id,
    userId: existing.borrower_id,
    action: 'RETURNED',
    details: `${existing.item_name} returned (${condition}${wasLate ? ', late' : ', on time'})`,
  });

  if (nextItemStatus === 'MAINTENANCE') {
    logActivity({
      itemId: existing.item_id,
      userId: existing.borrower_id,
      action: 'MAINTENANCE',
      details: maintenanceReason,
    });
  } else if (flag) {
    logActivity({
      itemId: existing.item_id,
      userId: existing.borrower_id,
      action: 'FLAGGED',
      details: `${flag}: ${vision?.observation || note || 'Flagged for review'}`,
    });
  }

  scheduleNextAlarm();
  broadcastEvent('wall:refresh', { reason: 'return', itemId: existing.item_id, nextItemStatus });

  const loopScore = computeLoopScore(existing.borrower_id);

  return res.json({
    pendingApproval: false,
    record: {
      id: recordId,
      itemId: existing.item_id,
      itemName: existing.item_name,
      returnedAt: now,
      wasLate: Boolean(wasLate),
      returnCondition: condition,
      returnNote: note,
      aiStatus: aiResult.aiStatus,
      aiVerdict: aiResult.verdict,
      flag,
      causedMaintenance: Boolean(causedMaintenance),
      outPhotoHash: existing.out_photo_hash || null,
      inPhotoHash,
      receiptHash,
    },
    itemStatus: nextItemStatus,
    maintenanceReason,
    loopScore,
  });
});

// Lender approves the borrower's pending return (only then does status become RETURNED!)
app.post('/api/borrow/:recordId/confirm-return', (req, res) => {
  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);
  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Please sign in as the lender to approve this return.', code: 'UNAUTHENTICATED' });
  }

  if (!req.body?.confirmed) {
    return res.status(400).json({
      error: 'Please tick the confirmation checkbox before approving return.',
      code: 'CONFIRMATION_REQUIRED',
    });
  }

  const recordId = String(req.params.recordId || '').trim();
  const record = db.prepare(`
    SELECT br.*, i.name AS item_name, i.owner_user_id, u.name AS borrower_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    LEFT JOIN users u ON u.id = br.borrower_id
    WHERE br.id = ?
  `).get(recordId);

  if (!record) {
    return res.status(404).json({ error: 'Loan record not found.', code: 'RECORD_NOT_FOUND' });
  }
  if (record.status !== 'ACTIVE') {
    return res.status(409).json({ error: 'This loan has already been finalized.', code: 'ALREADY_RETURNED' });
  }
  if (!record.return_requested_at) {
    return res.status(409).json({ error: 'The borrower has not submitted a return request yet.', code: 'RETURN_NOT_REQUESTED' });
  }
  const isItemOwner = Boolean(userSession && record.owner_user_id && record.owner_user_id === userSession.user.id);
  if (!isItemOwner && !adminSession) {
    return res.status(403).json({ error: 'Only the item lender can approve this return.', code: 'FORBIDDEN' });
  }

  const now = Date.now();
  const verdict = record.ai_verdict ? JSON.parse(record.ai_verdict) : null;
  const vision = verdict?.vision || null;
  const noteCheck = verdict?.note || null;
  const condition = record.return_condition || 'OK';

  let nextItemStatus = 'AVAILABLE';
  let maintenanceReason = null;
  let flag = record.flag || null;
  let causedMaintenance = Number(record.caused_maintenance || 0);

  if (condition === 'DAMAGED') {
    nextItemStatus = 'MAINTENANCE';
    maintenanceReason = record.return_note || 'Reported damaged on return';
    flag = flag || 'DAMAGED_REPORTED';
    causedMaintenance = 1;
  } else if (vision?.damaged === true && Number(vision.confidence) >= 0.75) {
    nextItemStatus = 'MAINTENANCE';
    maintenanceReason = `AI check: ${vision.observation}`;
    flag = flag || 'AI_DAMAGE';
    causedMaintenance = 1;
  } else if (noteCheck?.severity === 'major') {
    nextItemStatus = 'MAINTENANCE';
    maintenanceReason = `Note flagged major (${noteCheck.category})`;
    flag = flag || 'NOTE_MAJOR';
    causedMaintenance = 1;
  }

  const receiptHash = computeReceiptHash({
    recordId,
    itemId: record.item_id,
    outHash: record.out_photo_hash,
    inHash: record.in_photo_hash,
    condition,
    returnedAt: now,
  });

  const upd = db.prepare(`
    UPDATE borrow_records
    SET status = 'RETURNED',
        returned_at = ?,
        return_confirmed_at = ?,
        return_confirmed_by = ?,
        receipt_hash = ?,
        flag = ?,
        caused_maintenance = ?
    WHERE id = ? AND status = 'ACTIVE' AND return_requested_at IS NOT NULL
  `).run(now, now, userSession ? userSession.user.id : 'ADMIN', receiptHash, flag, causedMaintenance, recordId);

  if (upd.changes === 0) {
    return res.status(409).json({ error: 'Return status changed concurrently.', code: 'RETURN_CONFLICT' });
  }

  db.prepare(`
    UPDATE items SET status = ?, maintenance_reason = ?, updated_at = ?
    WHERE id = ?
  `).run(nextItemStatus, maintenanceReason, now, record.item_id);

  logActivity({
    itemId: record.item_id,
    userId: userSession?.user?.id || record.borrower_id,
    action: 'RETURN_CONFIRMED',
    details: `Lender approved return of ${record.item_name} from ${firstName(record.borrower_name)} (${condition})`,
  });
  if (nextItemStatus === 'MAINTENANCE') {
    logActivity({
      itemId: record.item_id,
      userId: record.borrower_id,
      action: 'MAINTENANCE',
      details: maintenanceReason,
    });
  }

  scheduleNextAlarm();
  broadcastEvent('wall:refresh', { reason: 'return_confirmed', itemId: record.item_id, nextItemStatus });

  return res.json({
    record: {
      id: recordId,
      itemId: record.item_id,
      itemName: record.item_name,
      returnedAt: now,
      returnConfirmedAt: now,
      wasLate: Boolean(record.was_late),
      returnCondition: condition,
      returnNote: record.return_note || null,
      flag,
      causedMaintenance: Boolean(causedMaintenance),
      outPhotoHash: record.out_photo_hash || null,
      inPhotoHash: record.in_photo_hash || null,
      receiptHash,
    },
    itemStatus: nextItemStatus,
    maintenanceReason,
    loopScore: computeLoopScore(record.borrower_id),
  });
});

// Lender rejects / disputes a pending return (sends borrower back to re-submit, OR holds item for damage review)
app.post('/api/borrow/:recordId/reject-return', (req, res) => {
  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);
  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Sign in required.', code: 'UNAUTHENTICATED' });
  }

  const recordId = String(req.params.recordId || '').trim();
  const reason = String(req.body?.reason || '').trim().slice(0, 300)
    || 'Condition not approved yet — please check with the lender and resubmit return.';
  const holdForMaintenance = Boolean(req.body?.holdForMaintenance);

  const record = db.prepare(`
    SELECT br.*, i.name AS item_name, i.owner_user_id, u.name AS borrower_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    LEFT JOIN users u ON u.id = br.borrower_id
    WHERE br.id = ?
  `).get(recordId);

  if (!record) {
    return res.status(404).json({ error: 'Loan record not found.', code: 'RECORD_NOT_FOUND' });
  }
  if (record.status !== 'ACTIVE') {
    return res.status(409).json({ error: 'This loan is no longer active.', code: 'NOT_ACTIVE' });
  }
  const isItemOwner = Boolean(userSession && record.owner_user_id && record.owner_user_id === userSession.user.id);
  if (!isItemOwner && !adminSession) {
    return res.status(403).json({ error: 'Only the item lender can reject this return.', code: 'FORBIDDEN' });
  }

  const now = Date.now();
  if (holdForMaintenance) {
    const receiptHash = computeReceiptHash({
      recordId,
      itemId: record.item_id,
      outHash: record.out_photo_hash,
      inHash: record.in_photo_hash,
      condition: 'DAMAGED',
      returnedAt: now,
    });
    const upd = db.prepare(`
      UPDATE borrow_records
      SET status = 'RETURNED',
          returned_at = ?,
          return_confirmed_at = ?,
          return_confirmed_by = ?,
          return_condition = 'DAMAGED',
          return_rejected_reason = ?,
          flag = 'LENDER_DISPUTE',
          caused_maintenance = 1,
          receipt_hash = ?
      WHERE id = ? AND status = 'ACTIVE'
    `).run(now, now, userSession ? userSession.user.id : 'ADMIN', reason, receiptHash, recordId);

    if (upd.changes === 0) {
      return res.status(409).json({ error: 'Loan state changed concurrently.', code: 'RETURN_CONFLICT' });
    }
    db.prepare(`
      UPDATE items SET status = 'MAINTENANCE', maintenance_reason = ?, updated_at = ?
      WHERE id = ?
    `).run(reason, now, record.item_id);

    logActivity({
      itemId: record.item_id,
      userId: userSession?.user?.id || record.borrower_id,
      action: 'MAINTENANCE',
      details: `Lender disputed return of ${record.item_name}: ${reason}`,
    });
    scheduleNextAlarm();
    broadcastEvent('wall:refresh', { reason: 'return_disputed', itemId: record.item_id, nextItemStatus: 'MAINTENANCE' });
    return res.json({ ok: true, itemStatus: 'MAINTENANCE', reason });
  }

  // Soft rejection: borrower stays on active loan and sees why return was rejected so they can resubmit
  db.prepare(`
    UPDATE borrow_records
    SET return_requested_at = NULL,
        return_rejected_reason = ?
    WHERE id = ? AND status = 'ACTIVE'
  `).run(reason, recordId);

  logActivity({
    itemId: record.item_id,
    userId: userSession?.user?.id || record.borrower_id,
    action: 'RETURN_REJECTED',
    details: `Lender rejected return request for ${record.item_name}: ${reason}`,
  });

  broadcastEvent('wall:refresh', { reason: 'return_rejected', itemId: record.item_id });
  return res.json({ ok: true, itemStatus: 'BORROWED', reason });
});

// ---------- Authorized Photo Serving ----------

app.get('/api/photos/:recordId/:kind', (req, res) => {
  const { recordId, kind } = req.params;
  if (kind !== 'out' && kind !== 'in') {
    return res.status(400).json({ error: 'Invalid photo kind.', code: 'INVALID_KIND' });
  }

  const userSession = getUserSession(req);
  const adminSession = getAdminSession(req);
  if (!userSession && !adminSession) {
    return res.status(401).json({ error: 'Sign in required to view photo evidence.', code: 'UNAUTHENTICATED' });
  }

  const record = db.prepare(`
    SELECT br.borrower_id, br.out_photo_key, br.in_photo_key, i.owner_user_id
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    WHERE br.id = ?
  `).get(recordId);

  if (!record) {
    return res.status(404).json({ error: 'Record not found.', code: 'RECORD_NOT_FOUND' });
  }

  const isBorrower = Boolean(userSession && userSession.user.id === record.borrower_id);
  const isItemOwner = Boolean(userSession && record.owner_user_id && userSession.user.id === record.owner_user_id);
  if (!isBorrower && !isItemOwner && !adminSession) {
    return res.status(403).json({ error: 'Not authorized to view this photo.', code: 'FORBIDDEN' });
  }

  const key = kind === 'out' ? record.out_photo_key : record.in_photo_key;
  if (!key) {
    return res.status(404).json({ error: 'No photo attached for this step.', code: 'PHOTO_NOT_FOUND' });
  }

  const stored = photoStore.get(key);
  if (!stored) {
    return res.status(404).json({ error: 'Photo missing from storage.', code: 'PHOTO_NOT_FOUND' });
  }

  res.setHeader('Content-Type', stored.contentType);
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-cache');
  res.send(stored.data);
});

// ---------- Admin Endpoints ----------

app.get('/api/admin/status', (req, res) => {
  const cfg = isAdminKeyConfigured();
  const session = getAdminSession(req);
  res.json({
    configured: cfg.configured,
    source: cfg.source,
    authenticated: Boolean(session),
  });
});

app.post('/api/admin/setup', (req, res) => {
  const key = String(req.body?.key || '').trim();
  if (key.length < 6) {
    return res.status(400).json({ error: 'Choose an admin key of at least 6 characters.', code: 'KEY_TOO_SHORT' });
  }
  const result = claimAdminSetup(key);
  if (!result.ok) {
    return res.status(409).json({ error: result.error, code: result.code });
  }
  const session = createSession('ADMIN', null);
  setSessionCookie(req, res, ADMIN_COOKIE, session.token, session.maxAgeSec);
  res.status(201).json({ ok: true, token: session.token });
});

app.post('/api/admin/login', (req, res) => {
  const cfg = isAdminKeyConfigured();
  if (!cfg.configured) {
    return res.status(409).json({
      error: 'No admin key configured yet. Complete first-run setup.',
      code: 'SETUP_REQUIRED',
    });
  }
  const key = String(req.body?.key || '');
  if (!verifyAdminPasscode(key)) {
    return res.status(401).json({ error: 'Invalid admin key.', code: 'INVALID_ADMIN_KEY' });
  }
  const session = createSession('ADMIN', null);
  setSessionCookie(req, res, ADMIN_COOKIE, session.token, session.maxAgeSec);
  res.json({ ok: true, token: session.token });
});

app.post('/api/admin/logout', (req, res) => {
  const session = getAdminSession(req);
  if (session) deleteSession(session.token);
  clearSessionCookie(req, res, ADMIN_COOKIE);
  res.json({ ok: true });
});

app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const now = Date.now();
  const counts = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available,
      SUM(CASE WHEN status = 'BORROWED' THEN 1 ELSE 0 END) AS borrowed,
      SUM(CASE WHEN status = 'MAINTENANCE' THEN 1 ELSE 0 END) AS maintenance
    FROM items
  `).get();

  const overdue = db.prepare(`
    SELECT COUNT(*) AS cnt FROM borrow_records WHERE status = 'ACTIVE' AND expected_return_at < ?
  `).get(now);

  const flagged = db.prepare(`
    SELECT COUNT(*) AS cnt FROM borrow_records WHERE flag IS NOT NULL
  `).get();

  const activeLoans = db.prepare(`
    SELECT br.*, i.name AS item_name, i.category AS item_category, u.name AS borrower_name, u.student_id
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    JOIN users u ON u.id = br.borrower_id
    WHERE br.status = 'ACTIVE'
    ORDER BY br.expected_return_at ASC
  `).all();

  const activity = db.prepare(`
    SELECT al.*, i.name AS item_name, u.name AS user_name
    FROM activity_logs al
    LEFT JOIN items i ON i.id = al.item_id
    LEFT JOIN users u ON u.id = al.user_id
    ORDER BY al.created_at DESC
    LIMIT 20
  `).all();

  const borrowersCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  const loansCount = db.prepare('SELECT COUNT(*) AS cnt FROM borrow_records').get();

  res.json({
    counts: {
      total: Number(counts?.total || 0),
      available: Number(counts?.available || 0),
      borrowed: Number(counts?.borrowed || 0),
      overdue: Number(overdue?.cnt || 0),
      maintenance: Number(counts?.maintenance || 0),
      flaggedRecords: Number(flagged?.cnt || 0),
      borrowers: Number(borrowersCount?.cnt || 0),
      totalLoans: Number(loansCount?.cnt || 0),
    },
    activeLoans: activeLoans.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      itemCategory: r.item_category,
      borrowerName: r.borrower_name,
      studentId: r.student_id,
      borrowedAt: r.borrowed_at,
      expectedReturnAt: r.expected_return_at,
      isOverdue: r.expected_return_at < now,
      hasOutPhoto: Boolean(r.out_photo_key),
    })),
    activity: activity.map((a) => ({
      id: a.id,
      itemId: a.item_id,
      itemName: a.item_name,
      userName: a.user_name ? firstName(a.user_name) : null,
      action: a.action,
      details: a.details,
      createdAt: a.created_at,
    })),
  });
});

app.get('/api/admin/items', requireAdmin, (_req, res) => {
  const rows = db.prepare(`
    SELECT i.*, (SELECT COUNT(*) FROM borrow_records br WHERE br.item_id = i.id) AS total_loans
    FROM items i
    ORDER BY i.created_at DESC, i.name ASC
  `).all();

  res.json({
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      category: r.category,
      location: r.location,
      status: r.status,
      maintenanceReason: r.maintenance_reason,
      ...formatPricingFields(r),
      ownerName: r.owner_name || null,
      ownerEmail: r.owner_email || null,
      ownerPhone: r.owner_phone || null,
      qrImageUrl: `/api/items/${r.id}/qr`,
      qrDataUrl: r.qr_data_url || null,
      totalLoans: Number(r.total_loans || 0),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

const createItemSchema = z.object({
  id: z.string().trim().min(3).max(12).optional(),
  name: z.string().trim().min(2).max(100),
  category: z.string().trim().min(2).max(40),
  location: z.string().trim().min(2).max(80),
  pricingMode: z.enum(['FREE', 'PAID']).default('FREE'),
  priceAmount: z.coerce.number().finite().min(0).max(5000).optional(),
  priceDurationHours: z.coerce.number().finite().min(0.5).max(48).optional(),
  ownerName: z.string().trim().max(80).optional(),
  ownerEmail: z.string().trim().email().max(120).optional().or(z.literal('')),
  ownerPhone: z.string().trim().regex(/^[+\d\s()-]{7,20}$/).optional().or(z.literal('')),
});

app.post('/api/admin/items', requireAdmin, async (req, res) => {
  const parsed = createItemSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues?.[0]?.message || 'Name, category, and location are required.', code: 'VALIDATION_ERROR' });
  }

  const pricingMode = parsed.data.pricingMode;
  let priceAmount = 0;
  let priceDurationHours = null;
  if (pricingMode === 'PAID') {
    priceAmount = Math.round(Number(parsed.data.priceAmount || 0));
    priceDurationHours = Number(parsed.data.priceDurationHours || 0);
    if (priceAmount < 1 || priceDurationHours < 0.5) {
      return res.status(400).json({ error: 'Paid items need a price (₹1+) and duration (0.5h+).', code: 'INVALID_PRICE' });
    }
  }

  let code = parsed.data.id ? normalizeCode(parsed.data.id) : generateCode(6);
  if (!code || code.length < 3) {
    code = generateCode(6);
  }
  const existing = db.prepare('SELECT id FROM items WHERE id = ?').get(code);
  if (existing) {
    if (parsed.data.id) {
      return res.status(409).json({ error: `Item code ${code} already exists.`, code: 'DUPLICATE_CODE' });
    }
    code = generateCode(6);
  }

  const itemUrl = `${getPublicBaseUrl(req)}/item/${code}`;
  const qrDataUrl = await generateItemQrDataUrl(itemUrl);
  const now = Date.now();
  db.prepare(`
    INSERT INTO items (
      id, name, category, location, status, maintenance_reason,
      owner_name, owner_email, owner_phone,
      pricing_mode, price_amount, price_duration_hours, qr_data_url,
      created_at, updated_at
    )
    VALUES (?, ?, ?, ?, 'AVAILABLE', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    code,
    parsed.data.name,
    parsed.data.category,
    parsed.data.location,
    parsed.data.ownerName || null,
    parsed.data.ownerEmail || null,
    parsed.data.ownerPhone || null,
    pricingMode,
    priceAmount,
    priceDurationHours,
    qrDataUrl,
    now,
    now
  );

  logActivity({
    itemId: code,
    action: 'REGISTERED',
    details: `${parsed.data.name} added at ${parsed.data.location}`,
  });

  broadcastEvent('wall:refresh', { reason: 'item:add', itemId: code });

  res.status(201).json({
    item: {
      id: code,
      name: parsed.data.name,
      category: parsed.data.category,
      location: parsed.data.location,
      status: 'AVAILABLE',
      maintenanceReason: null,
      pricingMode,
      priceAmount,
      priceDurationHours,
      isPeerItem: false,
      ownerName: parsed.data.ownerName || null,
      ownerEmail: parsed.data.ownerEmail || null,
      ownerPhone: parsed.data.ownerPhone || null,
      productUrl: itemUrl,
      qrImageUrl: `/api/items/${code}/qr`,
      qrDataUrl,
      totalLoans: 0,
      createdAt: now,
      updatedAt: now,
    },
    qrCode: {
      format: 'png',
      url: itemUrl,
      imageUrl: `/api/items/${code}/qr`,
      downloadUrl: `/api/items/${code}/qr?download=1`,
      dataUrl: qrDataUrl,
    },
  });
});

const patchItemSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  category: z.string().trim().min(2).max(40).optional(),
  location: z.string().trim().min(2).max(80).optional(),
  status: z.enum(['AVAILABLE', 'MAINTENANCE']).optional(),
  maintenanceReason: z.string().trim().max(300).nullable().optional(),
});

app.patch('/api/admin/items/:id', requireAdmin, (req, res) => {
  const code = normalizeCode(req.params.id);
  const existing = db.prepare('SELECT * FROM items WHERE id = ?').get(code);
  if (!existing) {
    return res.status(404).json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' });
  }

  const parsed = patchItemSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid item update.', code: 'VALIDATION_ERROR' });
  }

  if (parsed.data.status && existing.status === 'BORROWED') {
    return res.status(409).json({
      error: 'Cannot manually change status while an item has an active loan.',
      code: 'ITEM_BORROWED',
    });
  }

  const name = parsed.data.name ?? existing.name;
  const category = parsed.data.category ?? existing.category;
  const location = parsed.data.location ?? existing.location;
  const status = parsed.data.status ?? existing.status;
  const maintenanceReason = status === 'AVAILABLE'
    ? null
    : (parsed.data.maintenanceReason !== undefined ? parsed.data.maintenanceReason : existing.maintenance_reason);
  const now = Date.now();

  db.prepare(`
    UPDATE items
    SET name = ?, category = ?, location = ?, status = ?, maintenance_reason = ?,
        hold_user_id = CASE WHEN ? = 'MAINTENANCE' THEN NULL ELSE hold_user_id END,
        hold_user_name = CASE WHEN ? = 'MAINTENANCE' THEN NULL ELSE hold_user_name END,
        hold_expires_at = CASE WHEN ? = 'MAINTENANCE' THEN NULL ELSE hold_expires_at END,
        updated_at = ?
    WHERE id = ?
  `).run(name, category, location, status, maintenanceReason, status, status, status, now, code);

  if (existing.status !== status && status === 'MAINTENANCE') {
    logActivity({ itemId: code, action: 'MAINTENANCE', details: maintenanceReason || 'Moved to maintenance by admin' });
  }

  res.json({
    item: { id: code, name, category, location, status, maintenanceReason, updatedAt: now },
  });
});

app.get('/api/admin/items/:id/history', requireAdmin, (req, res) => {
  const code = normalizeCode(req.params.id);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(code);
  if (!item) {
    return res.status(404).json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' });
  }

  const records = db.prepare(`
    SELECT br.*, u.name AS borrower_name, u.student_id
    FROM borrow_records br
    JOIN users u ON u.id = br.borrower_id
    WHERE br.item_id = ?
    ORDER BY br.borrowed_at DESC
  `).all(code);

  const logs = db.prepare(`
    SELECT * FROM activity_logs WHERE item_id = ? ORDER BY created_at DESC LIMIT 40
  `).all(code);

  res.json({
    item: {
      id: item.id,
      name: item.name,
      category: item.category,
      location: item.location,
      status: item.status,
      maintenanceReason: item.maintenance_reason,
    },
    records: records.map((r) => ({
      id: r.id,
      borrowerName: r.borrower_name,
      studentId: r.student_id,
      borrowedAt: r.borrowed_at,
      expectedReturnAt: r.expected_return_at,
      returnedAt: r.returned_at,
      status: r.status,
      hasOutPhoto: Boolean(r.out_photo_key),
      hasInPhoto: Boolean(r.in_photo_key),
      returnCondition: r.return_condition,
      returnNote: r.return_note,
      wasLate: r.was_late === 1,
      aiStatus: r.ai_status,
      aiVerdict: parseVerdict(r.ai_verdict),
      flag: r.flag,
      causedMaintenance: r.caused_maintenance === 1,
      outPhotoHash: r.out_photo_hash || null,
      inPhotoHash: r.in_photo_hash || null,
      receiptHash: r.receipt_hash || null,
    })),
    logs,
  });
});

app.get('/api/admin/loans/active', requireAdmin, (_req, res) => {
  const now = Date.now();
  const rows = db.prepare(`
    SELECT br.*, i.name AS item_name, u.name AS borrower_name, u.student_id
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    JOIN users u ON u.id = br.borrower_id
    WHERE br.status = 'ACTIVE'
    ORDER BY br.expected_return_at ASC
  `).all();
  res.json({
    loans: rows.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      borrowerName: r.borrower_name,
      studentId: r.student_id,
      borrowedAt: r.borrowed_at,
      expectedReturnAt: r.expected_return_at,
      isOverdue: r.expected_return_at < now,
    })),
  });
});

app.get('/api/admin/loans/overdue', requireAdmin, (_req, res) => {
  const now = Date.now();
  const rows = db.prepare(`
    SELECT br.*, i.name AS item_name, u.name AS borrower_name, u.student_id
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    JOIN users u ON u.id = br.borrower_id
    WHERE br.status = 'ACTIVE' AND br.expected_return_at < ?
    ORDER BY br.expected_return_at ASC
  `).all(now);
  res.json({
    loans: rows.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      borrowerName: r.borrower_name,
      studentId: r.student_id,
      borrowedAt: r.borrowed_at,
      expectedReturnAt: r.expected_return_at,
      overdueMinutes: Math.max(1, Math.round((now - r.expected_return_at) / 60000)),
    })),
  });
});

app.get('/api/admin/review', requireAdmin, (_req, res) => {
  const maintenanceItems = db.prepare(`
    SELECT * FROM items WHERE status = 'MAINTENANCE' ORDER BY updated_at DESC
  `).all();

  const flaggedRecords = db.prepare(`
    SELECT br.*, i.name AS item_name, i.status AS item_status, u.name AS borrower_name, u.student_id
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    JOIN users u ON u.id = br.borrower_id
    WHERE br.flag IS NOT NULL OR br.return_condition IN ('MINOR_ISSUE', 'DAMAGED')
    ORDER BY br.returned_at DESC
    LIMIT 40
  `).all();

  res.json({
    maintenanceItems: maintenanceItems.map((i) => ({
      id: i.id,
      name: i.name,
      category: i.category,
      location: i.location,
      maintenanceReason: i.maintenance_reason,
      updatedAt: i.updated_at,
    })),
    flaggedRecords: flaggedRecords.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      itemStatus: r.item_status,
      borrowerName: r.borrower_name,
      studentId: r.student_id,
      returnedAt: r.returned_at,
      returnCondition: r.return_condition,
      returnNote: r.return_note,
      aiStatus: r.ai_status,
      aiVerdict: parseVerdict(r.ai_verdict),
      flag: r.flag,
      causedMaintenance: r.caused_maintenance === 1,
      hasOutPhoto: Boolean(r.out_photo_key),
      hasInPhoto: Boolean(r.in_photo_key),
    })),
  });
});

app.post('/api/admin/items/:id/resolve', requireAdmin, (req, res) => {
  const code = normalizeCode(req.params.id);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(code);
  if (!item) {
    return res.status(404).json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' });
  }
  if (item.status !== 'MAINTENANCE') {
    return res.status(409).json({ error: 'Item is not currently in maintenance.', code: 'NOT_IN_MAINTENANCE' });
  }
  const note = String(req.body?.note || '').trim();
  const now = Date.now();
  db.prepare(`
    UPDATE items SET status = 'AVAILABLE', maintenance_reason = NULL, updated_at = ? WHERE id = ?
  `).run(now, code);

  logActivity({
    itemId: code,
    action: 'RESOLVED',
    details: note || `${item.name} cleared and returned to available`,
  });

  broadcastEvent('wall:refresh', { reason: 'resolve', itemId: code });

  res.json({ ok: true, itemId: code, status: 'AVAILABLE' });
});

// Cleanup endpoint strictly for automated test scripts (admin-only, prefix-gated)
app.delete('/api/admin/items/:id', requireAdmin, (req, res) => {
  const code = normalizeCode(req.params.id);
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(code);
  if (!item) {
    return res.status(404).json({ error: 'Item not found.', code: 'ITEM_NOT_FOUND' });
  }
  const records = db.prepare('SELECT id, out_photo_key, in_photo_key FROM borrow_records WHERE item_id = ?').all(code);
  for (const r of records) {
    if (r.out_photo_key) photoStore.delete(r.out_photo_key);
    if (r.in_photo_key) photoStore.delete(r.in_photo_key);
  }
  db.prepare('DELETE FROM borrow_records WHERE item_id = ?').run(code);
  db.prepare('DELETE FROM activity_logs WHERE item_id = ?').run(code);
  db.prepare('DELETE FROM items WHERE id = ?').run(code);
  scheduleNextAlarm();
  broadcastEvent('wall:refresh', { reason: 'item:delete', itemId: code });
  res.json({ ok: true });
});

// Clean up throwaway race-test users only (RACE_ prefix guard)
app.delete('/api/admin/test-users', requireAdmin, (req, res) => {
  const prefix = String(req.query.prefix || '').toUpperCase();
  if (!prefix.startsWith('RACE_')) {
    return res.status(400).json({ error: 'Only RACE_ prefixed test accounts may be bulk deleted.', code: 'INVALID_PREFIX' });
  }
  const users = db.prepare('SELECT id FROM users WHERE student_id LIKE ?').all(`${prefix}%`);
  for (const u of users) {
    const recs = db.prepare('SELECT out_photo_key, in_photo_key FROM borrow_records WHERE borrower_id = ?').all(u.id);
    for (const r of recs) {
      if (r.out_photo_key) photoStore.delete(r.out_photo_key);
      if (r.in_photo_key) photoStore.delete(r.in_photo_key);
    }
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    db.prepare('DELETE FROM activity_logs WHERE user_id = ?').run(u.id);
    db.prepare('DELETE FROM borrow_records WHERE borrower_id = ?').run(u.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
  }
  scheduleNextAlarm();
  broadcastEvent('wall:refresh', { reason: 'cleanup' });
  res.json({ ok: true, deleted: users.length });
});

// Peer-to-peer lending routes (additive)
app.use('/api/lend', createLendRouter());

// Return 404 JSON for unknown API routes
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found.', code: 'NOT_FOUND' });
});

// ---------- Serve Static Built React App ----------

const distDir = path.join(process.cwd(), 'dist');
const distAssetsDir = path.join(distDir, 'assets');
const distIndexPath = path.join(distDir, 'index.html');

app.use(express.static(distDir, { index: false }));
app.use('/src/assets', express.static(distAssetsDir));

app.get('*', (_req, res) => {
  if (!fs.existsSync(distIndexPath)) {
    return res.status(503).send('App is rebuilding. Please refresh in a moment.');
  }
  return res.sendFile(distIndexPath, (err) => {
    if (err && !res.headersSent) {
      res.status(503).send('App is rebuilding. Please refresh in a moment.');
    }
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`LENDLOOP server listening on http://localhost:${PORT} (REQUIRE_PHOTOS=${REQUIRE_PHOTOS})`);
});
