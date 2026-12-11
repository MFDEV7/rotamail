import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import jwt from 'jsonwebtoken';

let cachedSecrets = null;

function loadOrCreateSecrets(dataDir) {
  if (cachedSecrets) return cachedSecrets;

  const envAccess = String(process.env.JWT_ACCESS_SECRET || '').trim();
  const envRefresh = String(process.env.JWT_REFRESH_SECRET || '').trim();
  const envEnc = String(process.env.ENCRYPTION_KEY || '').trim();

  // When all 3 secrets come from environment variables (e.g. Render Blueprint), never touch disk
  if (envAccess && envRefresh && envEnc) {
    cachedSecrets = {
      jwtAccessSecret: envAccess,
      jwtRefreshSecret: envRefresh,
      encryptionKey: crypto.createHash('sha256').update(envEnc).digest(),
    };
    return cachedSecrets;
  }

  const secretsPath = path.join(dataDir, '.secrets.json');
  let fileSecrets = {};
  if (fs.existsSync(secretsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
      if (parsed && typeof parsed === 'object') fileSecrets = parsed;
    } catch {
      fileSecrets = {};
    }
  }

  let dirty = false;
  if (!envAccess && !fileSecrets.jwtAccessSecret) {
    fileSecrets.jwtAccessSecret = crypto.randomBytes(48).toString('hex');
    dirty = true;
  }
  if (!envRefresh && !fileSecrets.jwtRefreshSecret) {
    fileSecrets.jwtRefreshSecret = crypto.randomBytes(48).toString('hex');
    dirty = true;
  }
  if (!envEnc && !fileSecrets.encryptionKeyHex) {
    fileSecrets.encryptionKeyHex = crypto.randomBytes(32).toString('hex');
    dirty = true;
  }

  if (dirty) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(secretsPath, JSON.stringify(fileSecrets, null, 2), { mode: 0o600 });
  }

  const rawEncHex = String(fileSecrets.encryptionKeyHex || '').trim();
  const encryptionKey = envEnc
    ? crypto.createHash('sha256').update(envEnc).digest()
    : /^[0-9a-f]{64}$/i.test(rawEncHex)
    ? Buffer.from(rawEncHex, 'hex')
    : crypto.createHash('sha256').update(rawEncHex || 'rotamail-fallback').digest();

  cachedSecrets = {
    jwtAccessSecret: envAccess || fileSecrets.jwtAccessSecret,
    jwtRefreshSecret: envRefresh || fileSecrets.jwtRefreshSecret,
    encryptionKey,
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
  } catch (err) {
    console.warn(
      '[RotaMail Security] Şifreli gizli anahtar çözülemedi (ENCRYPTION_KEY değişmiş veya geçici disk sıfırlanmış olabilir):',
      err instanceof Error ? err.message : String(err)
    );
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

// Periodic cleanup of expired brute-force entries to prevent memory leaks
setInterval(() => {
  const now = Date.now();
  for (const [k, entry] of failedLoginTracker.entries()) {
    const expiredLock = entry.lockedUntil && entry.lockedUntil <= now;
    const staleWindow = !entry.lockedUntil && now - entry.firstAt > 15 * 60 * 1000;
    if (expiredLock || staleWindow) {
      failedLoginTracker.delete(k);
    }
  }
}, 5 * 60 * 1000).unref();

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
  if (failedLoginTracker.size > 5000 && !failedLoginTracker.has(key)) {
    const firstKey = failedLoginTracker.keys().next().value;
    if (firstKey) failedLoginTracker.delete(firstKey);
  }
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

// Parse any valid IPv6 literal (including :: compression and trailing IPv4 dotted-quad) into 8 canonical 16-bit groups
function parseIpv6Groups(raw) {
  let s = raw.toLowerCase();
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1 or 64:ff9b::169.254.169.254) into two hex groups
  const lastColon = s.lastIndexOf(':');
  if (lastColon !== -1 && s.slice(lastColon + 1).includes('.')) {
    const v4 = s.slice(lastColon + 1);
    if (!net.isIPv4(v4)) return null;
    const p = v4.split('.').map(Number);
    const hi = ((p[0] << 8) | p[1]).toString(16);
    const lo = ((p[2] << 8) | p[3]).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const full = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

function groupsToIpv4(hi, lo) {
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

// --- SSRF Protection for Public Web Crawler & Keep-Alive ---
function isPrivateIp(rawIp) {
  if (!rawIp) return true;
  const ip = String(rawIp).trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) return true;
    if (parts[0] === 192 && parts[1] === 0 && parts[2] === 2) return true;
    if (parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const g = parseIpv6Groups(ip);
    if (!g) return true;
    const allZeroPrefix6 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    // ::/128, ::1/128, and ::/96 (IPv4-compatible IPv6)
    if (allZeroPrefix6) return true;
    // ::ffff:0:0/96 (IPv4-mapped) -> validate embedded IPv4
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
      return isPrivateIp(groupsToIpv4(g[6], g[7]));
    }
    // ::ffff:0:0:0/96 (IPv4-translated)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
      return isPrivateIp(groupsToIpv4(g[6], g[7]));
    }
    // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64 well-known & local-use)
    if (g[0] === 0x0064 && g[1] === 0xff9b) {
      if (g[2] === 0x0001) return true;
      if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
        return isPrivateIp(groupsToIpv4(g[6], g[7]));
      }
    }
    // 100::/64 (Discard-Only RFC 6666)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // 2001::/32 (Teredo) & 2001:db8::/32 (Documentation) & 2001:10::/28 (ORCHID)
    if (g[0] === 0x2001 && (g[1] === 0x0000 || g[1] === 0x0db8 || (g[1] & 0xfff0) === 0x0010)) {
      return true;
    }
    // 2002::/16 (6to4 — embedded IPv4 in groups 1 & 2)
    if (g[0] === 0x2002) {
      return isPrivateIp(groupsToIpv4(g[1], g[2]));
    }
    // fc00::/7 (Unique Local Address)
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-Local) & fec0::/10 (Deprecated Site-Local)
    if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (Multicast)
    if ((g[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export async function isSafePublicUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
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

/**
 * SSRF-safe fetch that validates the initial URL AND every 3xx redirect hop
 * before following it (never blind `redirect: 'follow'`).
 */
export async function safeFetch(
  initialUrl,
  {
    method = 'GET',
    headers = {},
    body,
    signal,
    maxRedirects = 5,
    allowInitialLocal = false,
    validateUrl = isSafePublicUrl,
  } = {}
) {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const skipCheck = hop === 0 && allowInitialLocal;
    if (!skipCheck) {
      const safe = await validateUrl(currentUrl);
      if (!safe) {
        throw new Error('Engellenen özel/yerel ağ adresi (SSRF koruması).');
      }
    }

    const res = await fetch(currentUrl, {
      method: hop === 0 ? method : method === 'POST' ? 'GET' : method,
      headers,
      body: hop === 0 ? body : undefined,
      signal,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      res.body?.cancel?.().catch(() => {});
      if (!location) return res;
      if (hop === maxRedirects) {
        throw new Error('Çok fazla yönlendirme (redirect limiti aşıldı).');
      }
      currentUrl = new URL(location, currentUrl).href;
      continue;
    }

    return res;
  }

  throw new Error('Yönlendirme limiti aşıldı.');
}
