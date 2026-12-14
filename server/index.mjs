import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import {
  DATA_DIR,
  DB_DRIVER,
  IS_TURSO,
  dbAll,
  dbGet,
  dbRun,
  getPublicSettings,
  initDatabase,
  isEmailSuppressed,
  logSecurityEvent,
  saveSettings,
} from './db.mjs';
import {
  COUNTRIES,
  COUNTRY_GROUPS,
  activeDiscoveryState,
  cancelLeadDiscovery,
  normalizeBusinessEmail,
  normalizeCountryCodes,
  startLeadDiscoveryJob,
  verifyEmailMx,
} from './leadFinder.mjs';
import {
  SMTP_PRESETS,
  dispatchEmailToLead,
  isMailTransportConfigured,
  sendTestEmail,
  verifySmtpConnection,
} from './mailer.mjs';
import {
  resetSchedulerFailureBreaker,
  runSchedulerTick,
  schedulerState,
  startScheduler,
} from './scheduler.mjs';
import {
  executeKeepAlivePing,
  getKeepAliveOverview,
  keepAliveRuntime,
  reloadKeepAliveTimer,
  validateKeepAliveUrl,
} from './keepAlive.mjs';
import {
  checkLoginLockout,
  clearAuthCookies,
  clearFailedLogins,
  createRateLimiter,
  hashPassword,
  hashToken,
  isHttpsRequest,
  recordFailedLogin,
  safeEqualStrings,
  setAuthCookies,
  signAccessToken,
  signRefreshToken,
  validateStrongPassword,
  verifyAccessToken,
  verifyPassword,
  verifyRefreshToken,
} from './security.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_DIST = path.resolve(__dirname, '../client/dist');

const app = express();
const PORT = Number(process.env.PORT) || 3847;
const HOST = process.env.HOST || '0.0.0.0';

app.set('trust proxy', 1);
app.disable('x-powered-by');

// 1. Security Headers (Helmet + CSP)
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        manifestSrc: ["'self'"],
        workerSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'no-referrer' },
  })
);

// --- Shared Validation & Sanitization Helpers ---
function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

const STRICT_EMAIL_RE =
  /^[^\s@/\\?#;,<>'"`]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;

function isValidStrictEmail(val) {
  const s = String(val || '').trim().toLowerCase();
  return s.length > 0 && s.length <= 254 && !s.includes('..') && STRICT_EMAIL_RE.test(s);
}

function isCsvClosingBoundary(str, idx, specificDelim = null) {
  let j = idx;
  while (j < str.length && str[j] === ' ') j++;
  if (j >= str.length) return true;
  const c = str[j];
  if (c === '\n' || c === '\r') return true;
  if (specificDelim !== null) return c === specificDelim;
  return c === ';' || c === ',' || c === '\t' || c === '|';
}

// RFC 4180 field-boundary quote-aware CSV record splitter supporting multi-line quoted cells
// without letting mid-field quotes (e.g. `20" Konteyner`) swallow subsequent rows
function splitCsvRecords(rawText, maxRecords = 2000) {
  const str = String(rawText || '').replace(/^\uFEFF/, '');
  const records = [];
  let cur = '';
  let inQuotes = false;
  let atFieldStart = true;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inQuotes) {
      if (ch === '"') {
        if (str[i + 1] === '"') {
          cur += '""';
          i++;
        } else if (isCsvClosingBoundary(str, i + 1)) {
          inQuotes = false;
          cur += ch;
        } else {
          cur += ch;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      cur += ch;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && str[i + 1] === '\n') i++;
      const trimmed = cur.trim();
      if (trimmed) {
        records.push(trimmed);
        if (records.length >= maxRecords) return records;
      }
      cur = '';
      atFieldStart = true;
    } else {
      cur += ch;
      if (ch === ';' || ch === ',' || ch === '\t' || ch === '|') {
        atFieldStart = true;
      } else if (ch !== ' ') {
        atFieldStart = false;
      }
    }
  }
  const tail = cur.trim();
  if (tail && records.length < maxRecords) {
    records.push(tail);
  }
  return records;
}

function normalizeCsvHeader(h) {
  return String(h || '')
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .replace(/\u0307/g, '')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9]/g, '');
}

function parseOptionalIsoDate(val) {
  if (val === undefined) return { provided: false, value: null, invalid: false };
  if (val === null || String(val).trim() === '') return { provided: true, value: null, invalid: false };
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return { provided: true, value: null, invalid: true };
  return { provided: true, value: d.toISOString(), invalid: false };
}

function sanitizeHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || /\s/.test(s)) return '';
  let candidate = s;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
    candidate = `https://${candidate}`;
  }
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const host = u.hostname.toLowerCase();
    // Require a real domain with TLD (reject single-word strings like "Almanya" or "DE")
    if (!host || !host.includes('.') || host.startsWith('.') || host.endsWith('.')) return '';
    return u.href;
  } catch {
    return '';
  }
}

function isValidHHMM(val) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(val || '').trim());
  if (!m) return false;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h >= 0 && h <= 23 && min >= 0 && min <= 59;
}

function detectCsvDelimiter(line) {
  const str = String(line || '').replace(/^\uFEFF/, '');
  const delimiters = [';', '\t', '|', ','];
  let chosen = null;
  let bestCount = 0;
  for (const delim of delimiters) {
    let inQ = false;
    let atStart = true;
    let count = 0;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inQ) {
        if (ch === '"') {
          if (str[i + 1] === '"') {
            i++;
          } else if (isCsvClosingBoundary(str, i + 1, delim)) {
            inQ = false;
          }
        }
      } else if (ch === '"' && atStart) {
        inQ = true;
        atStart = false;
      } else if (ch === delim) {
        count++;
        atStart = true;
      } else if (ch !== ' ') {
        atStart = false;
      }
    }
    if (count > bestCount) {
      bestCount = count;
      chosen = delim;
    }
  }
  return chosen;
}

// RFC 4180 field-boundary quote-aware CSV line parser supporting ; , | and tab delimiters
// without splitting inside quoted fields or letting mid-field quotes swallow columns
function parseCsvLine(line, forcedDelimiter = null) {
  const str = String(line || '').replace(/^\uFEFF/, '');
  const chosen = forcedDelimiter || detectCsvDelimiter(str);
  if (!chosen) {
    const trimmed = str.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return [trimmed.slice(1, -1).replace(/""/g, '"').trim()];
    }
    return [trimmed];
  }

  const fields = [];
  let cur = '';
  let inQuotes = false;
  let atFieldStart = true;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inQuotes) {
      if (ch === '"') {
        if (str[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (isCsvClosingBoundary(str, i + 1, chosen)) {
          inQuotes = false;
        } else {
          cur += '"';
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      cur = '';
    } else if (ch === chosen) {
      fields.push(cur.trim());
      cur = '';
      atFieldStart = true;
    } else {
      cur += ch;
      if (ch !== ' ') atFieldStart = false;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function escapeCsvCell(val) {
  let str = String(val ?? '');
  // Neutralize Excel/Sheets Formula & DDE Injection (CWE-1236)
  if (/^[\t\r\n]*[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

// 2. Same-Origin-Aware Strict CORS (works on Render custom domains, VPS, LAN, and localhost)
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

if (process.env.RENDER_EXTERNAL_URL) {
  allowedOrigins.push(process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, ''));
}

app.use(
  cors((req, cb) => {
    const origin = req.headers.origin;
    if (!origin) return cb(null, { origin: true, credentials: true });

    const normalizedOrigin = origin.replace(/\/+$/, '');
    const host = req.get('host');
    const requestOwnOrigin = host ? `${isHttpsRequest(req) ? 'https' : 'http'}://${host}` : '';

    if (
      (requestOwnOrigin && normalizedOrigin.toLowerCase() === requestOwnOrigin.toLowerCase()) ||
      allowedOrigins.includes(normalizedOrigin) ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalizedOrigin)
    ) {
      return cb(null, { origin: true, credentials: true });
    }

    // Disallow cross-origin without triggering 500 Internal Server Error
    return cb(null, { origin: false });
  })
);

app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));

// 3. Rate Limiters
const apiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 240,
  message: 'Çok fazla API isteği gönderildi. Bir dakika bekleyin.',
});

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Çok fazla oturum isteği. Lütfen daha sonra tekrar deneyin.',
});

const discoveryLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 8,
  message: 'Kısa sürede çok fazla piyasa taraması başlatıldı. Birkaç dakika bekleyin.',
});

app.use('/api', apiLimiter);

// 4. CSRF Header Guard for state-changing API requests
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.path === '/cron/tick') return next();
  if (req.headers['x-requested-with'] !== 'RotaMail') {
    return res.status(403).json({ error: 'Güvenlik doğrulaması başarısız (CSRF koruması).' });
  }
  next();
});

// --- Helper: Issue Access + Refresh JWT pair ---
async function issueSessionTokens(user, req, res) {
  const jti = crypto.randomUUID();
  const accessToken = signAccessToken(user, DATA_DIR);
  const refreshToken = signRefreshToken(user, jti, DATA_DIR);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  await dbRun(
    `INSERT INTO refresh_tokens (jti, user_id, token_hash, user_agent, ip, expires_at, revoked, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    jti,
    user.id,
    hashToken(refreshToken),
    String(req.headers['user-agent'] || '').slice(0, 220),
    String(req.ip || ''),
    expiresAt,
    new Date().toISOString()
  );

  await dbRun(`DELETE FROM refresh_tokens WHERE datetime(expires_at) < datetime('now')`);

  setAuthCookies(res, req, accessToken, refreshToken);
  return { jti, accessToken, refreshToken };
}

async function getAuthenticatedUserFromRequest(req) {
  const bearer = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7).trim()
    : '';
  const token = bearer || req.cookies?.rotamail_access || '';
  if (!token) return null;

  try {
    const payload = verifyAccessToken(token, DATA_DIR);
    const user = await dbGet(
      'SELECT id, name, email, role, token_version, last_login_at FROM users WHERE id = ?',
      Number(payload.sub)
    );
    if (!user) return null;
    if (user.token_version !== payload.ver) return null;
    return user;
  } catch {
    return null;
  }
}

// Concurrency grace window (10s) so simultaneous requests (StrictMode / multi-tab wake)
// sharing a just-rotated refresh token coalesce instead of falsely triggering reuse revocation.
const recentRotations = new Map();

function clearRecentRotationsForUser(userId) {
  const uid = Number(userId);
  for (const [k, v] of recentRotations.entries()) {
    if (v.userId === uid) recentRotations.delete(k);
  }
}

setInterval(() => {
  const cutoff = Date.now() - 15_000;
  for (const [k, v] of recentRotations.entries()) {
    if (v.rotatedAt < cutoff) recentRotations.delete(k);
  }
}, 30_000).unref();

async function tryRotateRefreshToken(req, res) {
  const refreshToken = req.cookies?.rotamail_refresh || '';
  if (!refreshToken) return null;

  try {
    const payload = verifyRefreshToken(refreshToken, DATA_DIR);
    const jti = String(payload.jti);
    const incomingHash = hashToken(refreshToken);

    // 1. Coalesce concurrent requests carrying the same just-rotated token within 10s grace window
    const cached = recentRotations.get(jti);
    if (cached && cached.tokenHash === incomingHash && Date.now() - cached.rotatedAt < 10_000) {
      const outcome = await cached.promise;
      if (!outcome) return null;
      // Re-check that entry wasn't evicted by logout / revoke-all / change-password while awaiting!
      if (!recentRotations.has(jti)) return null;
      setAuthCookies(res, req, outcome.accessToken, outcome.refreshToken);
      return outcome.user;
    }

    // 2. Register in-flight rotation promise SYNCHRONOUSLY BEFORE any await (eliminates Turso RTT race!)
    let resolveRotation;
    const rotationPromise = new Promise((r) => {
      resolveRotation = r;
    });
    const entry = {
      userId: Number(payload.sub) || 0,
      tokenHash: incomingHash,
      rotatedAt: Date.now(),
      promise: rotationPromise,
    };
    recentRotations.set(jti, entry);

    try {
      const stored = await dbGet('SELECT * FROM refresh_tokens WHERE jti = ?', jti);
      if (
        !stored ||
        stored.token_hash !== incomingHash ||
        new Date(stored.expires_at).getTime() <= Date.now()
      ) {
        recentRotations.delete(jti);
        resolveRotation(null);
        return null;
      }
      entry.userId = Number(stored.user_id) || entry.userId;

      // Atomic single-winner revocation
      const revokeRes = await dbRun(
        'UPDATE refresh_tokens SET revoked = 1 WHERE jti = ? AND revoked = 0',
        jti
      );

      if (revokeRes.changes === 0) {
        // Truly revoked outside our grace window -> real token reuse attack!
        recentRotations.delete(jti);
        resolveRotation(null);
        clearRecentRotationsForUser(stored.user_id);
        await dbRun('UPDATE users SET token_version = token_version + 1 WHERE id = ?', stored.user_id);
        await dbRun('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', stored.user_id);
        await logSecurityEvent({
          event: 'token_reuse_detected',
          ip: req.ip,
          userAgent: req.headers['user-agent'],
          detail: `İptal edilmiş refresh token tekrar kullanıldı (user #${stored.user_id}); tüm oturumlar kapatıldı.`,
        });
        clearAuthCookies(res, req);
        return null;
      }

      const user = await dbGet(
        'SELECT id, name, email, role, token_version, last_login_at FROM users WHERE id = ?',
        stored.user_id
      );
      if (!user || user.token_version !== payload.ver) {
        recentRotations.delete(jti);
        resolveRotation(null);
        return null;
      }

      const tokens = await issueSessionTokens(user, req, res);
      entry.newJti = tokens.jti;
      entry.rotatedAt = Date.now();
      resolveRotation({ user, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken });
      return user;
    } catch (innerErr) {
      recentRotations.delete(jti);
      resolveRotation(null);
      throw innerErr;
    }
  } catch {
    return null;
  }
}

async function requireAuth(req, res, next) {
  let user = await getAuthenticatedUserFromRequest(req);
  if (!user) {
    user = await tryRotateRefreshToken(req, res);
  }
  if (!user) {
    return res.status(401).json({ error: 'Oturum gerekli veya süresi dolmuş. Lütfen giriş yapın.' });
  }
  req.user = user;
  next();
}

let lastExternalPingLogMs = 0;

async function recordExternalPingLog(endpointPath) {
  const baseUrl = (process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '') || 'self';
  await dbRun(
    `INSERT INTO ping_logs (target_url, status_code, ok, latency_ms, source, error_message, pinged_at)
     VALUES (?, 200, 1, 0, 'external_cron', '', ?)`,
    `${baseUrl}${endpointPath}`,
    new Date().toISOString()
  ).catch(() => {});
  await dbRun(
    `DELETE FROM ping_logs WHERE id NOT IN (SELECT id FROM ping_logs ORDER BY id DESC LIMIT 100)`
  ).catch(() => {});
}

// --- Public Health & Lightweight Keep-Alive Ping Endpoints ---
app.get('/api/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, status: 'up', db: DB_DRIVER, time: new Date().toISOString() });
});

app.get('/api/ping', (req, res) => {
  const src = String(req.query.source || '').trim();
  if (src === 'external' && Date.now() - lastExternalPingLogMs >= 60_000) {
    lastExternalPingLogMs = Date.now();
    // Log asynchronously so external cron services (cron-job.org) get an instant <1ms 200 OK
    recordExternalPingLog('/api/ping').catch(() => {});
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ pong: true, time: new Date().toISOString() });
});

// --- External Cron Tick Endpoint (locked behind CRON_SECRET) ---
app.all('/api/cron/tick', async (req, res) => {
  const expected = process.env.CRON_SECRET || '';
  if (!expected) {
    return res
      .status(403)
      .json({ error: 'Harici cron ucu devre dışı (CRON_SECRET ortam değişkeni tanımlı değil).' });
  }
  const provided = String(req.headers['x-cron-secret'] || req.query.key || '');
  if (!safeEqualStrings(provided, expected)) {
    return res.status(401).json({ error: 'Geçersiz cron anahtarı.' });
  }
  recordExternalPingLog('/api/cron/tick').catch(() => {});
  res.setHeader('Cache-Control', 'no-store');
  if (String(req.query.async || '') === '1' || req.method === 'HEAD') {
    runSchedulerTick().catch((err) => console.error('Async cron tick hatası:', err));
    return res.status(200).json({ ok: true, action: 'queued', time: new Date().toISOString() });
  }
  const result = await runSchedulerTick();
  res.json({ ok: true, action: result.action, time: new Date().toISOString() });
});

// --- JWT Authentication Routes ---
app.get('/api/auth/status', async (req, res) => {
  const countRow = await dbGet('SELECT COUNT(*) AS count FROM users');
  if (Number(countRow?.count || 0) === 0) {
    return res.json({ initialized: false, authenticated: false, user: null });
  }

  let user = await getAuthenticatedUserFromRequest(req);
  if (!user) {
    user = await tryRotateRefreshToken(req, res);
  }

  if (!user) {
    return res.json({ initialized: true, authenticated: false, user: null });
  }

  res.json({
    initialized: true,
    authenticated: true,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
});

let setupInFlight = false;

app.post('/api/auth/setup', authLimiter, async (req, res) => {
  if (setupInFlight) {
    return res.status(409).json({ error: 'İlk kurulum zaten işleniyor; lütfen birkaç saniye bekleyin.' });
  }
  setupInFlight = true;
  try {
    const countRow = await dbGet('SELECT COUNT(*) AS count FROM users');
    if (Number(countRow?.count || 0) > 0) {
      return res.status(403).json({
        error: 'Yönetici hesabı zaten oluşturulmuş. Yeni kayıt kapalıdır.',
      });
    }

    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (name.length < 2) {
      return res.status(400).json({ error: 'Ad Soyad en az 2 karakter olmalıdır.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
    }
    const pwErr = validateStrongPassword(password);
    if (pwErr) return res.status(400).json({ error: pwErr });

    const now = new Date().toISOString();
    const passwordHash = hashPassword(password);

    // Atomic single-owner insert prevents TOCTOU race across concurrent Turso requests
    const result = await dbRun(
      `INSERT INTO users (name, email, password_hash, role, token_version, created_at, last_login_at)
       SELECT ?, ?, ?, 'owner', 1, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM users)`,
      name,
      email,
      passwordHash,
      now,
      now
    );

    if (result.changes === 0) {
      return res.status(403).json({
        error: 'Yönetici hesabı zaten oluşturulmuş. Yeni kayıt kapalıdır.',
      });
    }

    const user = await dbGet(
      'SELECT id, name, email, role, token_version FROM users WHERE email = ?',
      email
    );

    await issueSessionTokens(user, req, res);
    await logSecurityEvent({
      event: 'owner_created',
      email,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      detail: 'İlk yönetici hesabı oluşturuldu ve JWT oturumu başlatıldı.',
    });

    res.status(201).json({
      ok: true,
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    });
  } finally {
    setupInFlight = false;
  }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  const lockoutMsg = checkLoginLockout(req.ip, email);
  if (lockoutMsg) {
    await logSecurityEvent({
      event: 'login_blocked',
      email,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      detail: 'Brute-force kilitlenmesi aktif.',
    });
    return res.status(429).json({ error: lockoutMsg });
  }

  const user = await dbGet('SELECT * FROM users WHERE email = ?', email);
  const valid = user ? verifyPassword(password, user.password_hash) : false;

  if (!user || !valid) {
    recordFailedLogin(req.ip, email);
    await logSecurityEvent({
      event: 'login_failed',
      email,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      detail: 'Hatalı e-posta veya şifre.',
    });
    return res.status(401).json({ error: 'E-posta veya şifre hatalı.' });
  }

  clearFailedLogins(req.ip, email);
  await dbRun('UPDATE users SET last_login_at = ? WHERE id = ?', new Date().toISOString(), user.id);

  await issueSessionTokens(user, req, res);
  await logSecurityEvent({
    event: 'login_success',
    email: user.email,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
    detail: 'JWT oturumu başarıyla açıldı.',
  });

  res.json({
    ok: true,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
});

app.post('/api/auth/refresh', authLimiter, async (req, res) => {
  const user = await tryRotateRefreshToken(req, res);
  if (!user) {
    return res.status(401).json({ error: 'Oturum yenilenemedi. Lütfen tekrar giriş yapın.' });
  }
  res.json({
    ok: true,
    user: { id: user.id, name: user.name, email: user.email, role: user.role },
  });
});

app.post('/api/auth/logout', async (req, res) => {
  const refreshToken = req.cookies?.rotamail_refresh || '';
  if (refreshToken) {
    try {
      const payload = verifyRefreshToken(refreshToken, DATA_DIR);
      const jti = String(payload.jti);
      // Walk & evict the ENTIRE multi-hop rotation chain (ancestors + descendants) so R1->R2->R3 logout kills R1 too!
      const toEvict = new Set([jti]);
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const [k, v] of recentRotations.entries()) {
          if (v.newJti && toEvict.has(v.newJti) && !toEvict.has(k)) {
            toEvict.add(k);
            expanded = true;
          }
          if (toEvict.has(k) && v.newJti && !toEvict.has(v.newJti)) {
            toEvict.add(v.newJti);
            expanded = true;
          }
        }
      }
      for (const k of toEvict) {
        recentRotations.delete(k);
      }
      for (const k of toEvict) {
        await dbRun('UPDATE refresh_tokens SET revoked = 1 WHERE jti = ?', k);
      }
    } catch {
      // ignore
    }
  }
  clearAuthCookies(res, req);
  res.json({ ok: true });
});

app.post('/api/auth/change-password', authLimiter, requireAuth, async (req, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');

  const user = await dbGet('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    await logSecurityEvent({
      event: 'password_change_failed',
      email: req.user.email,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      detail: 'Şifre değiştirme denemesinde mevcut şifre hatalı.',
    });
    return res.status(400).json({ error: 'Mevcut şifre hatalı.' });
  }

  const pwErr = validateStrongPassword(newPassword);
  if (pwErr) return res.status(400).json({ error: pwErr });

  const newHash = hashPassword(newPassword);
  const nextVer = (user.token_version || 1) + 1;

  clearRecentRotationsForUser(user.id);
  await dbRun(
    'UPDATE users SET password_hash = ?, token_version = ? WHERE id = ?',
    newHash,
    nextVer,
    user.id
  );
  await dbRun('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', user.id);

  const updated = await dbGet(
    'SELECT id, name, email, role, token_version FROM users WHERE id = ?',
    user.id
  );
  await issueSessionTokens(updated, req, res);

  await logSecurityEvent({
    event: 'password_changed',
    email: user.email,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
    detail: 'Şifre değiştirildi; eski JWT oturumları iptal edildi.',
  });

  res.json({ ok: true, message: 'Şifren güncellendi ve diğer cihazlardaki oturumlar kapatıldı.' });
});

app.post('/api/auth/revoke-all', requireAuth, async (req, res) => {
  clearRecentRotationsForUser(req.user.id);
  await dbRun('UPDATE users SET token_version = token_version + 1 WHERE id = ?', req.user.id);
  await dbRun('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', req.user.id);
  clearAuthCookies(res, req);

  await logSecurityEvent({
    event: 'sessions_revoked',
    email: req.user.email,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
    detail: 'Tüm aktif JWT oturumları kullanıcı tarafından sonlandırıldı.',
  });

  res.json({ ok: true });
});

// =========================================================================
// PROTECTED API ROUTES (All require valid JWT Access/Refresh Session)
// =========================================================================
app.use('/api', requireAuth);

// Keep-Alive & Render/Turso Server Controls
app.get('/api/keepalive/status', async (_req, res) => {
  const data = await getKeepAliveOverview();
  res.json(data);
});

app.put('/api/keepalive/config', async (req, res) => {
  const b = req.body || {};
  const urlCheck = await validateKeepAliveUrl(b.keepalive_url);
  if (!urlCheck.ok) {
    return res.status(400).json({ error: urlCheck.error });
  }
  const interval = clampInt(b.keepalive_interval_minutes, 1, 1440, 10);
  await saveSettings({
    keepalive_enabled: Boolean(b.keepalive_enabled),
    keepalive_url: urlCheck.value,
    keepalive_interval_minutes: interval,
    keepalive_run_scheduler: b.keepalive_run_scheduler !== false,
  });
  await reloadKeepAliveTimer();
  const data = await getKeepAliveOverview();
  res.json(data);
});

app.post('/api/keepalive/ping-now', async (_req, res) => {
  const result = await executeKeepAlivePing('manual');
  const overview = await getKeepAliveOverview();
  res.json({ result, overview });
});

// Security Audit Logs
app.get('/api/security/logs', async (_req, res) => {
  const rows = await dbAll('SELECT * FROM security_logs ORDER BY id DESC LIMIT 40');
  res.json(rows);
});

// Full JSON Backup Export
app.get('/api/backup/export', async (_req, res) => {
  const payload = {
    exported_at: new Date().toISOString(),
    app: 'RotaMail',
    db_driver: DB_DRIVER,
    campaigns: await dbAll('SELECT * FROM campaigns ORDER BY id ASC'),
    leads: await dbAll('SELECT * FROM leads ORDER BY id ASC'),
    scheduled_slots: await dbAll('SELECT * FROM scheduled_slots ORDER BY id ASC'),
    dispatch_logs: await dbAll('SELECT * FROM dispatch_logs ORDER BY id DESC LIMIT 2000'),
    suppression_list: await dbAll('SELECT * FROM suppression_list ORDER BY created_at DESC'),
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="rotamail-yedek.json"');
  res.send(JSON.stringify(payload, null, 2));
});

// Dashboard & Reports
app.get('/api/dashboard', async (_req, res) => {
  const settings = await getPublicSettings();

  const monthSent = Number(
    (
      await dbGet(
        `SELECT COUNT(*) AS count FROM dispatch_logs
         WHERE strftime('%Y-%m', sent_at, '+3 hours') = strftime('%Y-%m', 'now', '+3 hours')
           AND status = 'sent'`
      )
    )?.count || 0
  );

  const prevMonthSent = Number(
    (
      await dbGet(
        `SELECT COUNT(*) AS count FROM dispatch_logs
         WHERE strftime('%Y-%m', sent_at, '+3 hours') = strftime('%Y-%m', 'now', '+3 hours', 'start of month', '-1 month')
           AND status = 'sent'`
      )
    )?.count || 0
  );

  const todaySent = Number(
    (
      await dbGet(
        `SELECT COUNT(*) AS count FROM dispatch_logs
         WHERE date(sent_at, '+3 hours') = date('now', '+3 hours')
           AND status = 'sent'`
      )
    )?.count || 0
  );

  const totalSent = Number(
    (await dbGet(`SELECT COUNT(*) AS count FROM dispatch_logs WHERE status = 'sent'`))?.count || 0
  );

  const totalFailed = Number(
    (await dbGet(`SELECT COUNT(*) AS count FROM dispatch_logs WHERE status = 'failed'`))?.count || 0
  );

  const totalLeads = Number((await dbGet(`SELECT COUNT(*) AS count FROM leads`))?.count || 0);
  const pendingLeads = Number(
    (await dbGet(`SELECT COUNT(*) AS count FROM leads WHERE status IN ('pending', 'scheduled')`))
      ?.count || 0
  );
  const activeCampaigns = Number(
    (await dbGet(`SELECT COUNT(*) AS count FROM campaigns WHERE status = 'active'`))?.count || 0
  );
  const totalCampaigns = Number(
    (await dbGet(`SELECT COUNT(*) AS count FROM campaigns`))?.count || 0
  );

  const rawDaily = await dbAll(
    `SELECT date(sent_at, '+3 hours') AS day,
            SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS live_sent,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
     FROM dispatch_logs
     WHERE date(sent_at, '+3 hours') >= date('now', '+3 hours', '-13 days')
     GROUP BY day
     ORDER BY day ASC`
  );

  const dailyMap = new Map(rawDaily.map((r) => [r.day, r]));
  const dailySeries = [];
  const istanbulNowMs = Date.now() + 3 * 3600 * 1000;
  for (let i = 13; i >= 0; i--) {
    const d = new Date(istanbulNowMs - i * 86400 * 1000);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const key = `${yyyy}-${mm}-${dd}`;
    const entry = dailyMap.get(key);
    dailySeries.push({
      date: key,
      label: new Date(`${key}T12:00:00Z`).toLocaleDateString('tr-TR', {
        day: '2-digit',
        month: 'short',
      }),
      sent: Number(entry?.live_sent || 0),
      failed: Number(entry?.failed || 0),
    });
  }

  const monthlySeries = (
    await dbAll(
      `SELECT strftime('%Y-%m', sent_at, '+3 hours') AS month,
              SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM dispatch_logs
       GROUP BY month
       ORDER BY month DESC
       LIMIT 6`
    )
  ).reverse();

  const recentLogs = await dbAll(`SELECT * FROM dispatch_logs ORDER BY id DESC LIMIT 30`);

  const upcomingSlots = await dbAll(
    `SELECT s.*, c.name AS campaign_name, c.status AS campaign_status
     FROM scheduled_slots s
     JOIN campaigns c ON c.id = s.campaign_id
     WHERE s.status IN ('pending', 'running')
     ORDER BY datetime(s.run_at) ASC
     LIMIT 8`
  );

  const scheduledLeads = await dbAll(
    `SELECT l.id, l.company_name, l.email, l.scheduled_for, c.name AS campaign_name, c.status AS campaign_status
     FROM leads l
     JOIN campaigns c ON c.id = l.campaign_id
     WHERE l.status IN ('pending', 'scheduled')
       AND l.scheduled_for IS NOT NULL
       AND l.scheduled_for != ''
     ORDER BY datetime(l.scheduled_for) ASC
     LIMIT 8`
  );

  const successRate =
    totalSent + totalFailed > 0
      ? Math.round((totalSent / (totalSent + totalFailed)) * 1000) / 10
      : 100;

  res.json({
    metrics: {
      monthSent,
      prevMonthSent,
      todaySent,
      globalDailyLimit: Number(settings.global_daily_limit) || 50,
      totalSent,
      totalFailed,
      successRate,
      totalLeads,
      pendingLeads,
      activeCampaigns,
      totalCampaigns,
    },
    smtpConfigured: isMailTransportConfigured(settings),
    schedulerEnabled: Boolean(settings.scheduler_enabled),
    schedulerState,
    dbDriver: DB_DRIVER,
    isTurso: IS_TURSO,
    keepAlive: {
      active: keepAliveRuntime.active,
      intervalMinutes: keepAliveRuntime.intervalMinutes,
      lastPingAt: keepAliveRuntime.lastPingAt,
      lastOk: keepAliveRuntime.lastOk,
    },
    dailySeries,
    monthlySeries,
    recentLogs,
    upcomingSlots,
    scheduledLeads,
  });
});

// Campaigns CRUD
app.get('/api/campaigns', async (_req, res) => {
  const rows = await dbAll(
    `SELECT c.*,
            (SELECT COUNT(*) FROM leads l WHERE l.campaign_id = c.id) AS total_leads,
            (SELECT COUNT(*) FROM leads l WHERE l.campaign_id = c.id AND l.status IN ('pending', 'scheduled')) AS pending_leads,
            (SELECT COUNT(*) FROM leads l WHERE l.campaign_id = c.id AND l.status = 'sent') AS sent_leads,
            (SELECT COUNT(*) FROM leads l WHERE l.campaign_id = c.id AND l.status = 'failed') AS failed_leads
     FROM campaigns c
     ORDER BY c.id DESC`
  );
  res.json(rows);
});

app.post('/api/campaigns', async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const subject = String(b.subject || '').trim();
  const bodyText = String(b.body_text || '').trim();
  if (!name || !subject || !bodyText) {
    return res.status(400).json({ error: 'Kampanya adı, konu ve e-posta içeriği zorunludur.' });
  }
  const startDateParsed = parseOptionalIsoDate(b.start_date);
  const endDateParsed = parseOptionalIsoDate(b.end_date);
  if (startDateParsed.invalid || endDateParsed.invalid) {
    return res.status(400).json({ error: 'Geçersiz başlangıç veya bitiş tarihi formatı.' });
  }
  if (
    startDateParsed.value &&
    endDateParsed.value &&
    new Date(startDateParsed.value) > new Date(endDateParsed.value)
  ) {
    return res.status(400).json({ error: 'Başlangıç tarihi bitiş tarihinden sonra olamaz.' });
  }
  const sendWindowStart = String(b.send_window_start || '09:00').trim();
  const sendWindowEnd = String(b.send_window_end || '18:00').trim();
  if (!isValidHHMM(sendWindowStart) || !isValidHHMM(sendWindowEnd)) {
    return res.status(400).json({ error: 'Mesai saatleri geçerli HH:MM (00:00–23:59) biçiminde olmalıdır.' });
  }
  const now = new Date().toISOString();
  const result = await dbRun(
    `INSERT INTO campaigns (
      name, company_name, sector, keywords, cities, countries, subject, body_text,
      status, schedule_mode, interval_minutes, daily_limit,
      send_window_start, send_window_end, start_date, end_date,
      single_send_only, auto_discover, auto_discover_interval_hours,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    name,
    String(b.company_name || '').trim(),
    String(b.sector || 'Genel B2B').trim(),
    String(b.keywords || '').trim(),
    String(b.cities || '').trim(),
    normalizeCountryCodes(b.countries || 'TR').join(','),
    subject,
    bodyText,
    b.status === 'active' ? 'active' : 'paused',
    ['interval', 'dates', 'both'].includes(b.schedule_mode) ? b.schedule_mode : 'interval',
    clampInt(b.interval_minutes, 1, 1440, 15),
    clampInt(b.daily_limit, 1, 5000, 40),
    sendWindowStart,
    sendWindowEnd,
    startDateParsed.value,
    endDateParsed.value,
    b.single_send_only === false || b.single_send_only === 0 ? 0 : 1,
    b.auto_discover === false || b.auto_discover === 0 ? 0 : 1,
    clampInt(b.auto_discover_interval_hours, 1, 720, 24),
    now,
    now
  );

  const created = await dbGet('SELECT * FROM campaigns WHERE id = ?', Number(result.lastInsertRowid));
  res.status(201).json(created);
});

app.put('/api/campaigns/:id', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz kampanya kimliği.' });
  const existing = await dbGet('SELECT * FROM campaigns WHERE id = ?', id);
  if (!existing) return res.status(404).json({ error: 'Kampanya bulunamadı.' });

  const b = req.body || {};
  const startDateParsed = parseOptionalIsoDate(b.start_date);
  const endDateParsed = parseOptionalIsoDate(b.end_date);
  if (startDateParsed.invalid || endDateParsed.invalid) {
    return res.status(400).json({ error: 'Geçersiz başlangıç veya bitiş tarihi formatı.' });
  }
  if (
    startDateParsed.value &&
    endDateParsed.value &&
    new Date(startDateParsed.value) > new Date(endDateParsed.value)
  ) {
    return res.status(400).json({ error: 'Başlangıç tarihi bitiş tarihinden sonra olamaz.' });
  }

  const nextStartDate = startDateParsed.provided ? startDateParsed.value : existing.start_date;
  const nextEndDate = endDateParsed.provided ? endDateParsed.value : existing.end_date;
  if (nextStartDate && nextEndDate && new Date(nextStartDate) > new Date(nextEndDate)) {
    return res.status(400).json({ error: 'Başlangıç tarihi bitiş tarihinden sonra olamaz.' });
  }

  const nextName = b.name !== undefined ? String(b.name || '').trim() : existing.name;
  const nextSubject = b.subject !== undefined ? String(b.subject || '').trim() : existing.subject;
  const nextBody = b.body_text !== undefined ? String(b.body_text || '').trim() : existing.body_text;
  if (!nextName || !nextSubject || !nextBody) {
    return res.status(400).json({ error: 'Kampanya adı, konu ve e-posta içeriği boş bırakılamaz.' });
  }

  const validStatuses = ['active', 'paused', 'completed'];
  const nextStatus =
    b.status !== undefined
      ? validStatuses.includes(b.status)
        ? b.status
        : existing.status
      : existing.status;

  const validModes = ['interval', 'dates', 'both'];
  const nextMode =
    b.schedule_mode !== undefined
      ? validModes.includes(b.schedule_mode)
        ? b.schedule_mode
        : existing.schedule_mode
      : existing.schedule_mode;

  const nextStartWindow =
    b.send_window_start !== undefined ? String(b.send_window_start || '').trim() : existing.send_window_start;
  const nextEndWindow =
    b.send_window_end !== undefined ? String(b.send_window_end || '').trim() : existing.send_window_end;
  if (!isValidHHMM(nextStartWindow) || !isValidHHMM(nextEndWindow)) {
    return res.status(400).json({ error: 'Mesai saatleri geçerli HH:MM (00:00–23:59) biçiminde olmalıdır.' });
  }

  const now = new Date().toISOString();
  await dbRun(
    `UPDATE campaigns SET
      name = ?, company_name = ?, sector = ?, keywords = ?, cities = ?, countries = ?,
      subject = ?, body_text = ?, status = ?, schedule_mode = ?,
      interval_minutes = ?, daily_limit = ?, send_window_start = ?,
      send_window_end = ?, start_date = ?, end_date = ?,
      single_send_only = ?, auto_discover = ?, auto_discover_interval_hours = ?,
      updated_at = ?
     WHERE id = ?`,
    nextName,
    b.company_name !== undefined ? String(b.company_name || '').trim() : existing.company_name,
    b.sector !== undefined ? String(b.sector || '').trim() : existing.sector,
    b.keywords !== undefined ? String(b.keywords || '').trim() : existing.keywords,
    b.cities !== undefined ? String(b.cities || '').trim() : existing.cities,
    b.countries !== undefined
      ? normalizeCountryCodes(b.countries).join(',')
      : existing.countries || 'TR',
    nextSubject,
    nextBody,
    nextStatus,
    nextMode,
    b.interval_minutes !== undefined
      ? clampInt(b.interval_minutes, 1, 1440, existing.interval_minutes || 15)
      : existing.interval_minutes,
    b.daily_limit !== undefined
      ? clampInt(b.daily_limit, 1, 5000, existing.daily_limit || 40)
      : existing.daily_limit,
    nextStartWindow,
    nextEndWindow,
    startDateParsed.provided ? startDateParsed.value : existing.start_date,
    endDateParsed.provided ? endDateParsed.value : existing.end_date,
    b.single_send_only !== undefined
      ? b.single_send_only
        ? 1
        : 0
      : existing.single_send_only,
    b.auto_discover !== undefined ? (b.auto_discover ? 1 : 0) : existing.auto_discover,
    b.auto_discover_interval_hours !== undefined
      ? clampInt(b.auto_discover_interval_hours, 1, 720, existing.auto_discover_interval_hours || 24)
      : existing.auto_discover_interval_hours,
    now,
    id
  );

  res.json(await dbGet('SELECT * FROM campaigns WHERE id = ?', id));
});

app.post('/api/campaigns/:id/toggle', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz kampanya kimliği.' });
  const existing = await dbGet('SELECT * FROM campaigns WHERE id = ?', id);
  if (!existing) return res.status(404).json({ error: 'Kampanya bulunamadı.' });
  const nextStatus = existing.status === 'active' ? 'paused' : 'active';
  await dbRun(
    'UPDATE campaigns SET status = ?, updated_at = ? WHERE id = ?',
    nextStatus,
    new Date().toISOString(),
    id
  );
  res.json(await dbGet('SELECT * FROM campaigns WHERE id = ?', id));
});

app.delete('/api/campaigns/:id', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz kampanya kimliği.' });
  cancelLeadDiscovery(id);
  activeDiscoveryState.delete(id);
  await dbRun('DELETE FROM leads WHERE campaign_id = ?', id);
  await dbRun('DELETE FROM scheduled_slots WHERE campaign_id = ?', id);
  await dbRun('DELETE FROM discovery_runs WHERE campaign_id = ?', id);
  await dbRun('DELETE FROM campaigns WHERE id = ?', id);
  res.json({ ok: true });
});

// Automated Free Global Lead Discovery
app.get('/api/discovery/countries', (_req, res) => {
  res.json({ countries: COUNTRIES, groups: COUNTRY_GROUPS });
});

app.post('/api/discovery/start', discoveryLimiter, async (req, res) => {
  try {
    const { campaignId, keywords, cities, countries, maxLeads, multiEmailPerCompany } =
      req.body || {};
    const cid = parsePositiveInt(campaignId);
    if (!cid) return res.status(400).json({ error: 'Geçerli bir kampanya seçimi gerekli.' });

    const existing = activeDiscoveryState.get(cid);
    if (existing && existing.status === 'running') {
      return res.json({ alreadyRunning: true, state: existing });
    }

    const campaign = await dbGet('SELECT * FROM campaigns WHERE id = ?', cid);
    if (!campaign) {
      return res.status(404).json({ error: 'Seçilen kampanya bulunamadı.' });
    }

    const resolvedKeywords = String(
      keywords !== undefined ? keywords : campaign.keywords || ''
    ).trim();
    if (!resolvedKeywords) {
      return res
        .status(400)
        .json({ error: 'Arama başlatmak için en az bir sektör veya anahtar kelime girin.' });
    }

    const { progress, promise } = startLeadDiscoveryJob({
      campaign,
      keywords: resolvedKeywords,
      cities,
      countries: countries ? normalizeCountryCodes(countries) : undefined,
      maxLeads: clampInt(maxLeads, 5, 500, 60),
      multiEmailPerCompany: multiEmailPerCompany !== false,
    });

    promise.catch((err) => {
      console.error('Arka plan keşif hatası:', err);
    });

    res.json({
      started: true,
      state: progress,
    });
  } catch (err) {
    console.error('Tarama başlatma hatası:', err);
    res.status(500).json({
      error: 'Tarama başlatılırken sunucu hatası oluştu.',
    });
  }
});

app.post('/api/discovery/cancel/:campaignId', (req, res) => {
  const cid = parsePositiveInt(req.params.campaignId);
  if (!cid) return res.status(400).json({ error: 'Geçersiz kampanya kimliği.' });
  const cancelled = cancelLeadDiscovery(cid);
  res.json({ ok: true, cancelled });
});

app.get('/api/discovery/status/:campaignId', (req, res) => {
  const cid = parsePositiveInt(req.params.campaignId);
  if (!cid) return res.status(400).json({ error: 'Geçersiz kampanya kimliği.' });
  res.json({ state: activeDiscoveryState.get(cid) || null });
});

app.get('/api/discovery/runs', async (_req, res) => {
  const runs = await dbAll(
    `SELECT r.*, c.name AS campaign_name
     FROM discovery_runs r
     LEFT JOIN campaigns c ON c.id = r.campaign_id
     ORDER BY r.id DESC
     LIMIT 20`
  );
  res.json(runs);
});

// Leads CRUD + CSV Import
app.get('/api/leads', async (req, res) => {
  const { campaignId, status, country, search } = req.query;
  const clauses = [];
  const params = [];

  if (campaignId && campaignId !== 'all') {
    const cid = parsePositiveInt(campaignId);
    if (!cid) return res.status(400).json({ error: 'Geçersiz kampanya filtresi.' });
    clauses.push('l.campaign_id = ?');
    params.push(cid);
  }
  if (status && status !== 'all') {
    clauses.push('l.status = ?');
    params.push(String(status));
  }
  if (country && country !== 'all') {
    clauses.push('UPPER(l.country) = ?');
    params.push(String(country).toUpperCase());
  }
  if (search) {
    clauses.push(
      '(LOWER(l.company_name) LIKE ? OR LOWER(l.email) LIKE ? OR LOWER(l.city) LIKE ? OR LOWER(l.country) LIKE ?)'
    );
    const q = `%${String(search).trim().toLowerCase()}%`;
    params.push(q, q, q, q);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await dbAll(
    `SELECT l.*, c.name AS campaign_name
     FROM leads l
     JOIN campaigns c ON c.id = l.campaign_id
     ${where}
     ORDER BY l.id DESC
     LIMIT 2000`,
    ...params
  );

  res.json(rows);
});

app.post('/api/leads', async (req, res) => {
  const b = req.body || {};
  const campaignId = parsePositiveInt(b.campaignId || b.campaign_id);
  const email = normalizeBusinessEmail(b.email);
  const companyName = String(b.company_name || b.companyName || '').trim();

  if (!campaignId || !companyName || !b.email) {
    return res.status(400).json({ error: 'Kampanya, firma adı ve e-posta zorunludur.' });
  }
  if (!email) {
    return res.status(400).json({ error: 'Geçersiz kurumsal e-posta adresi formatı.' });
  }

  const campaign = await dbGet('SELECT id FROM campaigns WHERE id = ?', campaignId);
  if (!campaign) {
    return res.status(404).json({ error: 'Seçilen kampanya bulunamadı.' });
  }

  const schedParsed = parseOptionalIsoDate(b.scheduled_for);
  if (schedParsed.invalid) {
    return res.status(400).json({ error: 'Geçersiz planlama tarihi formatı.' });
  }

  if (await isEmailSuppressed(email)) {
    return res.status(409).json({ error: 'Bu e-posta adresi kara listede bulunduğu için eklenemez.' });
  }

  const mxOk = await verifyEmailMx(email);
  const now = new Date().toISOString();
  const scheduledFor = schedParsed.value;
  const status = scheduledFor ? 'scheduled' : 'pending';
  const safeWebsite = sanitizeHttpUrl(b.website);

  const result = await dbRun(
    `INSERT OR IGNORE INTO leads (
      campaign_id, company_name, email, website, phone, city, country, sector,
      source, mx_verified, status, scheduled_for, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?)`,
    campaignId,
    companyName,
    email,
    safeWebsite,
    String(b.phone || '').trim(),
    String(b.city || '').trim(),
    normalizeCountryCodes(b.country || 'TR')[0],
    String(b.sector || '').trim(),
    mxOk ? 1 : 0,
    status,
    scheduledFor,
    now
  );

  if (result.changes === 0) {
    return res.status(409).json({ error: 'Bu e-posta adresi bu kampanyada zaten kayıtlı.' });
  }

  res.status(201).json(await dbGet('SELECT * FROM leads WHERE id = ?', Number(result.lastInsertRowid)));
});

app.post('/api/leads/import-csv', async (req, res) => {
  const { campaignId, csvText } = req.body || {};
  const cid = parsePositiveInt(campaignId);
  if (!cid || !csvText) {
    return res.status(400).json({ error: 'Kampanya ve CSV içeriği gerekli.' });
  }
  const campaign = await dbGet('SELECT id FROM campaigns WHERE id = ?', cid);
  if (!campaign) {
    return res.status(404).json({ error: 'Seçilen kampanya bulunamadı.' });
  }

  const lines = splitCsvRecords(csvText, 2000);

  // Preload suppressed & existing emails once to avoid N×2 Turso round-trips
  const [supRows, existingRows] = await Promise.all([
    dbAll('SELECT LOWER(email) AS email FROM suppression_list'),
    dbAll('SELECT LOWER(email) AS email FROM leads WHERE campaign_id = ?', cid),
  ]);
  const blocked = new Set([
    ...supRows.map((r) => String(r.email || '').toLowerCase()),
    ...existingRows.map((r) => String(r.email || '').toLowerCase()),
  ]);

  // Detect optional header row (including Turkish headers & RotaMail's own export.csv format!)
  let headerMap = null;
  let headerDelimiter = null;
  let dataLines = lines;
  if (lines.length > 0) {
    const detectedDelim = detectCsvDelimiter(lines[0]);
    const firstCols = parseCsvLine(lines[0], detectedDelim).map(normalizeCsvHeader);
    const emailAliases = ['eposta', 'epostaadresi', 'email', 'emailaddress', 'mail'];
    const companyAliases = ['firma', 'firmaadi', 'company', 'companyname', 'sirket', 'sirketadi', 'unvan'];
    const metaAliases = [
      ...companyAliases,
      'telefon',
      'phone',
      'tel',
      'ulke',
      'country',
      'sehir',
      'city',
      'website',
      'web',
      'sektor',
      'sector',
    ];
    const hasEmailHeader = firstCols.some((h) => emailAliases.includes(h));
    const hasMetaHeader = firstCols.some((h) => metaAliases.includes(h));
    if (hasEmailHeader && hasMetaHeader) {
      const idxOf = (aliases) => firstCols.findIndex((h) => aliases.includes(h));
      headerMap = {
        company: idxOf(companyAliases),
        email: idxOf(emailAliases),
        phone: idxOf(['telefon', 'phone', 'tel']),
        website: idxOf(['website', 'web', 'url', 'site']),
        country: idxOf(['ulke', 'country']),
        city: idxOf(['sehir', 'city']),
        sector: idxOf(['sektor', 'sector']),
      };
      headerDelimiter = detectedDelim;
      dataLines = lines.slice(1);
    }
  }

  const unescapeCsvFormula = (v) =>
    String(v || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/^'(?=[=+\-@])/, '')
      .trim();

  let added = 0;
  let skipped = 0;
  const now = new Date().toISOString();

  for (const line of dataLines) {
    const parts = parseCsvLine(line, headerDelimiter);
    let company = '';
    let email = null;
    let phone = '';
    let city = '';
    let country = 'TR';
    let website = '';
    let sector = '';

    if (headerMap) {
      const rawEmail =
        headerMap.email >= 0
          ? parts[headerMap.email]
          : parts.find((p) => Boolean(normalizeBusinessEmail(unescapeCsvFormula(p))));
      email = normalizeBusinessEmail(unescapeCsvFormula(rawEmail));
      if (!email || blocked.has(email)) {
        skipped++;
        continue;
      }
      company =
        (headerMap.company >= 0 ? unescapeCsvFormula(parts[headerMap.company]) : '') ||
        email.split('@')[1].split('.')[0];
      phone = headerMap.phone >= 0 ? unescapeCsvFormula(parts[headerMap.phone]) : '';
      city = headerMap.city >= 0 ? unescapeCsvFormula(parts[headerMap.city]) : '';
      const countryRaw = headerMap.country >= 0 ? unescapeCsvFormula(parts[headerMap.country]).toUpperCase() : '';
      country = /^[A-Z]{2}$/.test(countryRaw) ? normalizeCountryCodes(countryRaw)[0] : 'TR';
      website = headerMap.website >= 0 ? sanitizeHttpUrl(unescapeCsvFormula(parts[headerMap.website])) : '';
      sector = headerMap.sector >= 0 ? unescapeCsvFormula(parts[headerMap.sector]) : '';
    } else {
      const emailIdx = parts.findIndex((p) => Boolean(normalizeBusinessEmail(unescapeCsvFormula(p))));
      if (emailIdx < 0) {
        skipped++;
        continue;
      }
      email = normalizeBusinessEmail(unescapeCsvFormula(parts[emailIdx]));
      if (!email || blocked.has(email)) {
        skipped++;
        continue;
      }
      const otherParts = parts.filter((_, idx) => idx !== emailIdx).map(unescapeCsvFormula);
      company = otherParts[0] || email.split('@')[1].split('.')[0];
      city = otherParts[1] || '';
      const countryCandidate = (otherParts[2] || '').toUpperCase();
      country = /^[A-Z]{2}$/.test(countryCandidate) ? normalizeCountryCodes(countryCandidate)[0] : 'TR';
      const rawWebsite =
        otherParts[3] || (otherParts[2] && !/^[A-Z]{2}$/.test(countryCandidate) ? otherParts[2] : '');
      website = sanitizeHttpUrl(rawWebsite);
    }

    blocked.add(email);

    const r = await dbRun(
      `INSERT OR IGNORE INTO leads (
        campaign_id, company_name, email, phone, city, country, website, sector, source, mx_verified, quality_score, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'csv', 0, 50, 'pending', ?)`,
      cid,
      company,
      email,
      phone,
      city,
      country,
      website,
      sector,
      now
    );
    if (r.changes > 0) added++;
    else skipped++;
  }

  res.json({ ok: true, added, skipped });
});

app.get('/api/leads/export.csv', async (req, res) => {
  const { campaignId, country, status } = req.query;
  const clauses = [];
  const params = [];
  if (campaignId && campaignId !== 'all') {
    const cid = parsePositiveInt(campaignId);
    if (!cid) return res.status(400).json({ error: 'Geçersiz kampanya filtresi.' });
    clauses.push('l.campaign_id = ?');
    params.push(cid);
  }
  if (country && country !== 'all') {
    clauses.push('UPPER(l.country) = ?');
    params.push(String(country).toUpperCase());
  }
  if (status && status !== 'all') {
    clauses.push('l.status = ?');
    params.push(String(status));
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await dbAll(
    `SELECT l.*, c.name AS campaign_name
     FROM leads l JOIN campaigns c ON c.id = l.campaign_id
     ${where}
     ORDER BY l.quality_score DESC, l.id DESC`,
    ...params
  );

  const header = 'Firma;E-posta;Telefon;Website;Ulke;Sehir;Sektor;Kaynak;Skor;Durum;Tarih\n';
  const body = rows
    .map((r) =>
      [
        r.company_name,
        r.email,
        r.phone || '',
        r.website || '',
        r.country || 'TR',
        r.city || '',
        r.sector || '',
        r.source || '',
        r.quality_score || 0,
        r.status,
        new Date(r.created_at).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' }),
      ]
        .map(escapeCsvCell)
        .join(';')
    )
    .join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="rotamail-firmalar.csv"');
  res.send('\uFEFF' + header + body);
});

app.post('/api/leads/retry-failed', async (req, res) => {
  const rawCid = req.body?.campaignId;
  const cid = rawCid !== undefined && rawCid !== null && rawCid !== '' ? parsePositiveInt(rawCid) : null;
  if (rawCid !== undefined && rawCid !== null && rawCid !== '' && !cid) {
    return res.status(400).json({ error: 'Geçersiz kampanya kimliği.' });
  }
  let result;
  if (cid) {
    result = await dbRun(
      `UPDATE leads SET status = 'pending', error_message = NULL WHERE campaign_id = ? AND status = 'failed'`,
      cid
    );
  } else {
    result = await dbRun(
      `UPDATE leads SET status = 'pending', error_message = NULL WHERE status = 'failed'`
    );
  }
  resetSchedulerFailureBreaker();
  res.json({ ok: true, count: result.changes });
});

app.post('/api/leads/bulk-action', async (req, res) => {
  const { ids, action, scheduled_for } = req.body || {};
  const validIds = Array.isArray(ids)
    ? ids.map((n) => parsePositiveInt(n)).filter(Boolean)
    : [];
  if (validIds.length === 0) {
    return res.status(400).json({ error: 'En az bir firma seçin.' });
  }

  const validActions = ['delete', 'schedule', 'reset_pending', 'unsubscribe'];
  if (!validActions.includes(action)) {
    return res.status(400).json({ error: 'Geçersiz toplu işlem türü.' });
  }

  let scheduleIso = null;
  if (action === 'schedule') {
    const parsed = parseOptionalIsoDate(scheduled_for);
    if (!parsed.value || parsed.invalid) {
      return res.status(400).json({ error: 'Toplu planlama için geçerli bir tarih ve saat seçin.' });
    }
    scheduleIso = parsed.value;
  }

  let affected = 0;
  for (const id of validIds.slice(0, 300)) {
    if (action === 'delete') {
      const r = await dbRun(`DELETE FROM leads WHERE id = ? AND status != 'sending'`, id);
      affected += r.changes;
    } else if (action === 'schedule') {
      const r = await dbRun(
        `UPDATE leads SET scheduled_for = ?, status = 'scheduled' WHERE id = ? AND status NOT IN ('sent', 'unsubscribed', 'sending')`,
        scheduleIso,
        id
      );
      affected += r.changes;
    } else if (action === 'reset_pending') {
      const r = await dbRun(
        `UPDATE leads SET status = 'pending', scheduled_for = NULL, error_message = NULL WHERE id = ? AND status NOT IN ('sent', 'unsubscribed', 'sending')`,
        id
      );
      affected += r.changes;
    } else if (action === 'unsubscribe') {
      const lead = await dbGet('SELECT email FROM leads WHERE id = ?', id);
      if (lead) {
        await dbRun(
          `INSERT OR IGNORE INTO suppression_list (email, reason, created_at) VALUES (?, ?, ?)`,
          lead.email.toLowerCase(),
          'Toplu kara listeye eklendi',
          new Date().toISOString()
        );
        const r = await dbRun(
          `UPDATE leads SET status = 'unsubscribed' WHERE LOWER(email) = ?`,
          lead.email.toLowerCase()
        );
        affected += r.changes;
      }
    }
  }
  res.json({ ok: true, affected });
});

app.put('/api/leads/:id', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
  const existing = await dbGet('SELECT * FROM leads WHERE id = ?', id);
  if (!existing) return res.status(404).json({ error: 'Kayıt bulunamadı.' });

  const b = req.body || {};
  if (existing.status === 'sending' && (b.status !== undefined || b.scheduled_for !== undefined)) {
    return res
      .status(409)
      .json({ error: 'Bu alıcıya şu an e-posta gönderiliyor; gönderim tamamlanana kadar durumu değiştirilemez.' });
  }
  const schedParsed = parseOptionalIsoDate(b.scheduled_for);
  if (schedParsed.invalid) {
    return res.status(400).json({ error: 'Geçersiz planlama tarihi formatı.' });
  }

  const scheduledFor = schedParsed.provided ? schedParsed.value : existing.scheduled_for;
  const validLeadStatuses = ['pending', 'scheduled', 'sent', 'failed', 'unsubscribed', 'skipped'];
  let status =
    b.status !== undefined && validLeadStatuses.includes(b.status) ? b.status : existing.status;

  if (schedParsed.provided && existing.status !== 'sent' && existing.status !== 'unsubscribed') {
    status = scheduledFor ? 'scheduled' : 'pending';
  }

  const nextWebsite =
    b.website !== undefined ? sanitizeHttpUrl(b.website) : existing.website;

  await dbRun(
    `UPDATE leads SET
      company_name = ?, city = ?, website = ?, phone = ?, scheduled_for = ?, status = ?
     WHERE id = ?`,
    b.company_name !== undefined ? String(b.company_name || '').trim() || existing.company_name : existing.company_name,
    b.city !== undefined ? String(b.city || '').trim() : existing.city,
    nextWebsite,
    b.phone !== undefined ? String(b.phone || '').trim() : existing.phone,
    scheduledFor,
    status,
    id
  );

  res.json(await dbGet('SELECT * FROM leads WHERE id = ?', id));
});

app.delete('/api/leads/:id', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz kayıt kimliği.' });
  const existing = await dbGet('SELECT status FROM leads WHERE id = ?', id);
  if (existing && existing.status === 'sending') {
    return res
      .status(409)
      .json({ error: 'Bu alıcıya şu an e-posta gönderiliyor; gönderim tamamlanana kadar silinemez.' });
  }
  await dbRun(`DELETE FROM leads WHERE id = ? AND status != 'sending'`, id);
  res.json({ ok: true });
});

app.post('/api/leads/:id/send-now', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz alıcı kimliği.' });
  const lead = await dbGet('SELECT * FROM leads WHERE id = ?', id);
  if (!lead) return res.status(404).json({ error: 'Alıcı bulunamadı.' });
  const campaign = await dbGet('SELECT * FROM campaigns WHERE id = ?', lead.campaign_id);
  if (!campaign) return res.status(404).json({ error: 'Kampanya bulunamadı.' });

  const result = await dispatchEmailToLead({ campaign, lead });
  res.json(result);
});

app.post('/api/leads/:id/unsubscribe', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz alıcı kimliği.' });
  const lead = await dbGet('SELECT * FROM leads WHERE id = ?', id);
  if (!lead) return res.status(404).json({ error: 'Alıcı bulunamadı.' });

  const now = new Date().toISOString();
  await dbRun(
    `INSERT OR IGNORE INTO suppression_list (email, reason, created_at) VALUES (?, ?, ?)`,
    lead.email.toLowerCase(),
    'Panelden kara listeye eklendi',
    now
  );
  await dbRun(
    `UPDATE leads SET status = 'unsubscribed' WHERE LOWER(email) = ?`,
    lead.email.toLowerCase()
  );
  res.json({ ok: true });
});

// Calendar Scheduled Slots
app.get('/api/schedule/slots', async (_req, res) => {
  const slots = await dbAll(
    `SELECT s.*, c.name AS campaign_name, c.status AS campaign_status
     FROM scheduled_slots s
     JOIN campaigns c ON c.id = s.campaign_id
     ORDER BY datetime(s.run_at) ASC`
  );
  res.json(slots);
});

app.post('/api/schedule/slots', async (req, res) => {
  const b = req.body || {};
  const campaignId = parsePositiveInt(b.campaign_id || b.campaignId);
  const runAtParsed = parseOptionalIsoDate(b.run_at || b.runAt);
  if (!campaignId || !runAtParsed.value || runAtParsed.invalid) {
    return res.status(400).json({ error: 'Kampanya ve geçerli bir tarih/saat seçin.' });
  }

  const campaign = await dbGet('SELECT id FROM campaigns WHERE id = ?', campaignId);
  if (!campaign) {
    return res.status(404).json({ error: 'Seçilen kampanya bulunamadı.' });
  }

  const now = new Date().toISOString();
  const result = await dbRun(
    `INSERT INTO scheduled_slots (
      campaign_id, run_at, batch_size, spacing_seconds, note, status, created_at
    ) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    campaignId,
    runAtParsed.value,
    clampInt(b.batch_size, 1, 200, 15),
    clampInt(b.spacing_seconds, 10, 3600, 30),
    String(b.note || '').trim(),
    now
  );

  res.status(201).json(
    await dbGet(
      `SELECT s.*, c.name AS campaign_name, c.status AS campaign_status
       FROM scheduled_slots s JOIN campaigns c ON c.id = s.campaign_id
       WHERE s.id = ?`,
      Number(result.lastInsertRowid)
    )
  );
});

app.delete('/api/schedule/slots/:id', async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) return res.status(400).json({ error: 'Geçersiz takvim kaydı kimliği.' });
  await dbRun('DELETE FROM scheduled_slots WHERE id = ?', id);
  res.json({ ok: true });
});

app.post('/api/scheduler/tick', async (_req, res) => {
  const result = await runSchedulerTick();
  res.json({ ...result, schedulerState });
});

// Dispatch Logs & CSV Report Export
app.get('/api/logs', async (req, res) => {
  const { status, search, campaignId } = req.query;
  const clauses = [];
  const params = [];

  if (campaignId && campaignId !== 'all') {
    const cid = parsePositiveInt(campaignId);
    if (!cid) return res.status(400).json({ error: 'Geçersiz kampanya filtresi.' });
    clauses.push('campaign_id = ?');
    params.push(cid);
  }
  if (status && status !== 'all') {
    clauses.push('status = ?');
    params.push(String(status));
  }
  if (search) {
    clauses.push('(LOWER(company_name) LIKE ? OR LOWER(recipient_email) LIKE ? OR LOWER(subject) LIKE ?)');
    const q = `%${String(search).trim().toLowerCase()}%`;
    params.push(q, q, q);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await dbAll(
    `SELECT * FROM dispatch_logs ${where} ORDER BY id DESC LIMIT 300`,
    ...params
  );
  res.json(rows);
});

app.get('/api/logs/export.csv', async (_req, res) => {
  const rows = await dbAll('SELECT * FROM dispatch_logs ORDER BY id DESC');
  const header = 'ID;Tarih;Kampanya;Firma;E-posta;Konu;Durum;Hata\n';
  const body = rows
    .map((r) =>
      [
        r.id,
        new Date(r.sent_at).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' }),
        r.campaign_name,
        r.company_name,
        r.recipient_email,
        r.subject,
        r.status,
        r.error_message || '',
      ]
        .map(escapeCsvCell)
        .join(';')
    )
    .join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="rotamail-rapor.csv"');
  res.send('\uFEFF' + header + body);
});

// Settings & SMTP Test
app.get('/api/settings', async (_req, res) => {
  res.json({
    settings: await getPublicSettings(),
    presets: SMTP_PRESETS,
  });
});

app.put('/api/settings', async (req, res) => {
  const patch = { ...(req.body || {}) };
  if ('keepalive_url' in patch) {
    const urlCheck = await validateKeepAliveUrl(patch.keepalive_url);
    if (!urlCheck.ok) {
      return res.status(400).json({ error: urlCheck.error });
    }
    patch.keepalive_url = urlCheck.value;
  }
  const updated = await saveSettings(patch);
  if (
    'smtp_provider' in patch ||
    'smtp_host' in patch ||
    'smtp_user' in patch ||
    'smtp_pass' in patch ||
    'from_email' in patch
  ) {
    resetSchedulerFailureBreaker();
  }
  if (
    'keepalive_enabled' in patch ||
    'keepalive_url' in patch ||
    'keepalive_interval_minutes' in patch
  ) {
    await reloadKeepAliveTimer();
  }
  res.json({ settings: updated });
});

app.post('/api/settings/test-smtp', async (req, res) => {
  try {
    const result = await verifySmtpConnection(req.body || null);
    resetSchedulerFailureBreaker();
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/api/settings/send-test', async (req, res) => {
  try {
    const rawCid = req.body?.campaignId;
    const cid = rawCid !== undefined && rawCid !== null && rawCid !== '' ? parsePositiveInt(rawCid) : null;
    const result = await sendTestEmail({
      toEmail: req.body?.toEmail,
      campaignId: cid,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

// Suppression List
app.get('/api/suppression', async (_req, res) => {
  res.json(await dbAll('SELECT * FROM suppression_list ORDER BY created_at DESC'));
});

app.post('/api/suppression', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const reason = String(req.body?.reason || 'Manuel eklendi').trim();
  if (!isValidStrictEmail(email)) {
    return res.status(400).json({ error: 'Geçerli bir e-posta adresi girin.' });
  }
  await dbRun(
    `INSERT OR REPLACE INTO suppression_list (email, reason, created_at) VALUES (?, ?, ?)`,
    email,
    reason,
    new Date().toISOString()
  );
  await dbRun(`UPDATE leads SET status = 'unsubscribed' WHERE LOWER(email) = ?`, email);
  res.status(201).json({ ok: true });
});

app.delete('/api/suppression/:email', async (req, res) => {
  // Express already decodes req.params.email once; never double-decode!
  const email = String(req.params.email || '').trim().toLowerCase();
  if (!email) return res.status(400).json({ error: 'Geçersiz e-posta adresi.' });
  await dbRun('DELETE FROM suppression_list WHERE LOWER(email) = ?', email);
  res.json({ ok: true });
});

// Serve built React frontend + PWA files
if (fs.existsSync(CLIENT_DIST)) {
  app.use(
    express.static(CLIENT_DIST, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    })
  );
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

// Express 5 error handler (respects 4xx status codes, checks headersSent, never leaks raw DB internals)
app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number(err?.status || err?.statusCode) || 500;
  if (status >= 400 && status < 500) {
    return res.status(status).json({
      error: status === 400 ? 'Geçersiz istek verisi (JSON formatını kontrol edin).' : err?.message || 'İstek reddedildi.',
    });
  }
  console.error('Sunucu hatası:', err);
  res.status(500).json({ error: 'Beklenmeyen bir sunucu hatası oluştu.' });
});

await initDatabase();
await reloadKeepAliveTimer();

app.listen(PORT, HOST, () => {
  console.log(
    `RotaMail sunucusu çalışıyor: http://localhost:${PORT} (DB: ${DB_DRIVER}, Keep-Alive: ${
      keepAliveRuntime.active ? `${keepAliveRuntime.intervalMinutes} dk` : 'kapalı'
    })`
  );
  startScheduler();
});
