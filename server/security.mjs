import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import jwt from 'jsonwebtoken';

let cachedSecrets = null;

function loadOrCreateSecrets(dataDir) {
  if (cachedSecrets) return cachedSecrets;

  const secretsPath = path.join(dataDir, '.secrets.json');
  let fileSecrets = {};
  if (fs.existsSync(secretsPath)) {
    try {
      fileSecrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
    } catch {
      fileSecrets = {};
    }
  }

  let dirty = false;
  if (!fileSecrets.jwtAccessSecret) {
    fileSecrets.jwtAccessSecret = crypto.randomBytes(48).toString('hex');
    dirty = true;
  }
  if (!fileSecrets.jwtRefreshSecret) {
    fileSecrets.jwtRefreshSecret = crypto.randomBytes(48).toString('hex');
    dirty = true;
  }
  if (!fileSecrets.encryptionKeyHex) {
    fileSecrets.encryptionKeyHex = crypto.randomBytes(32).toString('hex');
    dirty = true;
  }

  if (dirty) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(secretsPath, JSON.stringify(fileSecrets, null, 2), { mode: 0o600 });
  }

  cachedSecrets = {
    jwtAccessSecret: process.env.JWT_ACCESS_SECRET || fileSecrets.jwtAccessSecret,
    jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || fileSecrets.jwtRefreshSecret,
    encryptionKey: process.env.ENCRYPTION_KEY
      ? crypto.createHash('sha256').update(process.env.ENCRYPTION_KEY).digest()
      : Buffer.from(fileSecrets.encryptionKeyHex, 'hex'),
  };
  return cachedSecrets;
}

export function initSecurity(dataDir) {
  return loadOrCreateSecrets(dataDir);
}

// --- Password Hashing (scrypt + timingSafeEqual) ---
export function validateStrongPassword(password) {
  const pw = String(password || '');
  if (pw.length < 10) return 'Şifre en az 10 karakter olmalıdır.';
  if (pw.length > 128) return 'Şifre en fazla 128 karakter olabilir.';
  if (!/[a-zçğıöşü]/.test(pw)) return 'Şifre en az bir küçük harf içermelidir.';
  if (!/[A-ZÇĞİÖŞÜ]/.test(pw)) return 'Şifre en az bir büyük harf içermelidir.';
  if (!/[0-9]/.test(pw)) return 'Şifre en az bir rakam içermelidir.';
  return null;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !String(storedHash).startsWith('scrypt$')) return false;
  const parts = String(storedHash).split('$');
  if (parts.length !== 3) return false;
  const [, salt, hexKey] = parts;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(hexKey, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

// --- AES-256-GCM Secret Encryption at Rest ---
export function encryptSecret(plainText, dataDir) {
  if (!plainText) return '';
  if (String(plainText).startsWith('enc:v1:')) return plainText;
  const { encryptionKey } = loadOrCreateSecrets(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(stored, dataDir) {
  if (!stored) return '';
  const str = String(stored);
  if (!str.startsWith('enc:v1:')) return str;
  const parts = str.split(':');
  if (parts.length !== 5) return '';
  try {
    const { encryptionKey } = loadOrCreateSecrets(dataDir);
    const iv = Buffer.from(parts[2], 'hex');
    const tag = Buffer.from(parts[3], 'hex');
    const data = Buffer.from(parts[4], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// --- JWT Access + Refresh Tokens ---
export function signAccessToken(user, dataDir) {
  const { jwtAccessSecret } = loadOrCreateSecrets(dataDir);
  return jwt.sign(
    {
      sub: String(user.id),
      email: user.email,
      name: user.name,
      role: user.role || 'owner',
      ver: user.token_version || 1,
    },
    jwtAccessSecret,
    {
      algorithm: 'HS256',
      expiresIn: '15m',
      issuer: 'rotamail',
      audience: 'rotamail-panel',
    }
  );
}

export function signRefreshToken(user, jti, dataDir) {
  const { jwtRefreshSecret } = loadOrCreateSecrets(dataDir);
  return jwt.sign(
    {
      sub: String(user.id),
      ver: user.token_version || 1,
      jti,
    },
    jwtRefreshSecret,
    {
      algorithm: 'HS256',
      expiresIn: '7d',
      issuer: 'rotamail',
      audience: 'rotamail-refresh',
    }
  );
}

export function verifyAccessToken(token, dataDir) {
  const { jwtAccessSecret } = loadOrCreateSecrets(dataDir);
  return jwt.verify(token, jwtAccessSecret, {
    algorithms: ['HS256'],
    issuer: 'rotamail',
    audience: 'rotamail-panel',
  });
}

export function verifyRefreshToken(token, dataDir) {
  const { jwtRefreshSecret } = loadOrCreateSecrets(dataDir);
  return jwt.verify(token, jwtRefreshSecret, {
    algorithms: ['HS256'],
    issuer: 'rotamail',
    audience: 'rotamail-refresh',
  });
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function isHttpsRequest(req) {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

export function setAuthCookies(res, req, accessToken, refreshToken) {
  const secure = isHttpsRequest(req);
  res.cookie('rotamail_access', accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 15 * 60 * 1000,
  });
  res.cookie('rotamail_refresh', refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearAuthCookies(res, req) {
  const secure = isHttpsRequest(req);
  res.clearCookie('rotamail_access', { httpOnly: true, secure, sameSite: 'lax', path: '/' });
  res.clearCookie('rotamail_refresh', {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: '/api/auth',
  });
}

export function safeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// --- In-memory Rate Limiter & Brute-Force Protection ---
export function createRateLimiter({ windowMs, max, message, keyGenerator }) {
  const buckets = new Map();

  // Periodic cleanup every 5 minutes
  setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of buckets.entries()) {
      if (entry.resetAt <= now) buckets.delete(k);
    }
  }, 5 * 60 * 1000).unref();

  return (req, res, next) => {
    const now = Date.now();
    const key = keyGenerator ? keyGenerator(req) : req.ip || 'unknown';
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retrySec = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retrySec));
      return res.status(429).json({
        error: message || `Çok fazla istek. Lütfen ${retrySec} saniye sonra tekrar deneyin.`,
      });
    }
    next();
  };
}

const failedLoginTracker = new Map();

export function checkLoginLockout(ip, email) {
  const key = `${ip}|${String(email || '').toLowerCase()}`;
  const entry = failedLoginTracker.get(key);
  if (!entry) return null;
  if (entry.lockedUntil && entry.lockedUntil > Date.now()) {
    const mins = Math.ceil((entry.lockedUntil - Date.now()) / 60000);
    return `Çok fazla hatalı giriş denemesi. Güvenlik için ${mins} dakika beklenecek.`;
  }
  if (entry.lockedUntil && entry.lockedUntil <= Date.now()) {
    failedLoginTracker.delete(key);
  }
  return null;
}

export function recordFailedLogin(ip, email) {
  const key = `${ip}|${String(email || '').toLowerCase()}`;
  const now = Date.now();
  const entry = failedLoginTracker.get(key) || { count: 0, firstAt: now, lockedUntil: 0 };
  if (now - entry.firstAt > 15 * 60 * 1000) {
    entry.count = 0;
    entry.firstAt = now;
  }
  entry.count += 1;
  if (entry.count >= 5) {
    entry.lockedUntil = now + 15 * 60 * 1000;
  }
  failedLoginTracker.set(key, entry);
}

export function clearFailedLogins(ip, email) {
  failedLoginTracker.delete(`${ip}|${String(email || '').toLowerCase()}`);
}

// --- SSRF Protection for Public Web Crawler ---
function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe80:')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

export async function isSafePublicUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.localhost')
    ) {
      return false;
    }
    if (net.isIP(host)) {
      return !isPrivateIp(host);
    }
    const records = await Promise.race([
      dns.lookup(host, { all: true }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DNS timeout')), 3000)),
    ]);
    if (!Array.isArray(records) || records.length === 0) return false;
    return records.every((r) => !isPrivateIp(r.address));
  } catch {
    return false;
  }
}
