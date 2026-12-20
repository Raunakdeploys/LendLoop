import crypto from 'node:crypto';
import { db } from './db.js';

export const USER_COOKIE = 'll_user_session';
export const ADMIN_COOKIE = 'll_admin_session';

const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEYLEN = 32;
const USER_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
export const LOCKOUT_MAX_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 5 * 60 * 1000;

export function hashPin(pin, saltHex = null) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.pbkdf2Sync(String(pin), salt, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, 'sha256');
  return { hash: derived.toString('hex'), salt };
}

export function verifyPin(pin, storedHash, saltHex) {
  const { hash } = hashPin(pin, saltHex);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(String(storedHash), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function hashAdminKey(rawKey) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(rawKey), salt, 32);
  return `${salt}:${derived.toString('hex')}`;
}

export function verifyAdminKeyHash(rawKey, storedCombo) {
  if (!storedCombo || !storedCombo.includes(':')) return false;
  const [salt, hex] = storedCombo.split(':');
  const derived = crypto.scryptSync(String(rawKey), salt, 32);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function timingSafeStringEqual(a, b) {
  const digestA = crypto.createHash('sha256').update(String(a || '')).digest();
  const digestB = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function isAdminKeyConfigured() {
  if (process.env.ADMIN_KEY && process.env.ADMIN_KEY.trim().length > 0) {
    return { configured: true, source: 'env' };
  }
  const row = db.prepare('SELECT value FROM app_config WHERE key = ?').get('admin_key_hash');
  if (row?.value) {
    return { configured: true, source: 'setup' };
  }
  return { configured: false, source: 'none' };
}

export function verifyAdminPasscode(candidate) {
  const trimmed = String(candidate || '').trim();
  if (!trimmed) return false;

  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return timingSafeStringEqual(trimmed, envKey);
  }
  const row = db.prepare('SELECT value FROM app_config WHERE key = ?').get('admin_key_hash');
  if (!row?.value) return false;
  return verifyAdminKeyHash(trimmed, row.value);
}

export function claimAdminSetup(newKey) {
  const envKey = process.env.ADMIN_KEY?.trim();
  if (envKey) {
    return { ok: false, error: 'Admin key is already configured by the server environment.', code: 'ALREADY_CONFIGURED' };
  }
  const existing = db.prepare('SELECT value FROM app_config WHERE key = ?').get('admin_key_hash');
  if (existing?.value) {
    return { ok: false, error: 'Admin key has already been set up.', code: 'ALREADY_CONFIGURED' };
  }
  const hash = hashAdminKey(newKey);
  const res = db.prepare(`
    INSERT OR IGNORE INTO app_config (key, value, updated_at)
    VALUES ('admin_key_hash', ?, ?)
  `).run(hash, Date.now());

  if (res.changes === 0) {
    return { ok: false, error: 'Admin key has already been set up.', code: 'ALREADY_CONFIGURED' };
  }
  return { ok: true };
}

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export function createSession(kind, userId = null) {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const ttl = kind === 'ADMIN' ? ADMIN_SESSION_MS : USER_SESSION_MS;
  const expiresAt = Date.now() + ttl;

  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, kind, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(tokenHash, userId, kind, expiresAt);

  return { token: rawToken, expiresAt, maxAgeSec: Math.floor(ttl / 1000) };
}

export function deleteSession(rawToken) {
  if (!rawToken) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(rawToken));
}

export function cleanupExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
}

export function setSessionCookie(req, res, cookieName, rawToken, maxAgeSec) {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

  const parts = [
    `${cookieName}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSec}`,
  ];

  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req, res, cookieName) {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

  const parts = [
    `${cookieName}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];

  if (isHttps) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.append('Set-Cookie', parts.join('; '));
}

function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

function verifyMutationOrigin(req) {
  const method = req.method.toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return true;

  // Custom header or explicit Bearer token protects against cross-site form CSRF
  if (req.headers['x-requested-with'] || extractBearerToken(req)) return true;

  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser clients like curl / race-test.mjs

  try {
    const originHost = new URL(origin).host;
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    const host = forwardedHost || req.headers.host || '';
    return originHost === host;
  } catch {
    return false;
  }
}

export function getUserSession(req) {
  const bearer = extractBearerToken(req);
  const cookieToken = req.cookies?.[USER_COOKIE] || null;
  const rawToken = bearer || cookieToken;
  if (!rawToken) return null;

  const row = db.prepare(`
    SELECT s.token_hash, s.user_id, s.expires_at, u.student_id, u.name, u.created_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.kind = 'USER'
  `).get(hashToken(rawToken));

  if (!row || row.expires_at <= Date.now()) {
    return null;
  }

  return {
    token: rawToken,
    usedCookie: !bearer && Boolean(cookieToken),
    user: {
      id: row.user_id,
      studentId: row.student_id,
      name: row.name,
      createdAt: row.created_at,
    },
  };
}

export function getAdminSession(req) {
  const bearer = extractBearerToken(req);
  const cookieToken = req.cookies?.[ADMIN_COOKIE] || null;
  const rawToken = bearer || cookieToken;
  if (!rawToken) return null;

  const row = db.prepare(`
    SELECT token_hash, expires_at
    FROM sessions
    WHERE token_hash = ? AND kind = 'ADMIN'
  `).get(hashToken(rawToken));

  if (!row || row.expires_at <= Date.now()) {
    return null;
  }

  return {
    token: rawToken,
    usedCookie: !bearer && Boolean(cookieToken),
  };
}

export function requireUser(req, res, next) {
  const session = getUserSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Please sign in with your student ID and PIN.', code: 'UNAUTHENTICATED' });
  }
  if (session.usedCookie && !verifyMutationOrigin(req)) {
    return res.status(403).json({ error: 'Request origin mismatch.', code: 'CSRF_BLOCKED' });
  }
  req.user = session.user;
  req.userToken = session.token;
  return next();
}

export function requireAdmin(req, res, next) {
  const session = getAdminSession(req);
  if (!session) {
    return res.status(401).json({ error: 'Admin sign-in required.', code: 'ADMIN_UNAUTHENTICATED' });
  }
  if (session.usedCookie && !verifyMutationOrigin(req)) {
    return res.status(403).json({ error: 'Request origin mismatch.', code: 'CSRF_BLOCKED' });
  }
  req.adminToken = session.token;
  return next();
}
