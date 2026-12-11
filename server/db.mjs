import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@libsql/client';
import { decryptSecret, encryptSecret, initSecurity } from './security.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(__dirname, '../data');

fs.mkdirSync(DATA_DIR, { recursive: true });
initSecurity(DATA_DIR);

const TURSO_URL = String(process.env.TURSO_DATABASE_URL || '').trim();
const TURSO_TOKEN = String(process.env.TURSO_AUTH_TOKEN || '').trim();

export const IS_TURSO = Boolean(TURSO_URL);
export const DB_DRIVER = IS_TURSO ? 'turso' : 'local_sqlite';
export const DB_PATH = path.join(DATA_DIR, 'rotamail.db');

let tursoClient = null;
let localDb = null;

if (IS_TURSO) {
  if (!process.env.ENCRYPTION_KEY || !process.env.JWT_ACCESS_SECRET || !process.env.JWT_REFRESH_SECRET) {
    console.warn(
      '[RotaMail Uyarı] Turso bulut modunda ENCRYPTION_KEY / JWT_ACCESS_SECRET / JWT_REFRESH_SECRET ortam değişkenleri eksik; geçici disk sıfırlanırsa kayıtlı SMTP şifresi yeniden girilmek zorunda kalabilir.'
    );
  }
  tursoClient = createClient({
    url: TURSO_URL,
    authToken: TURSO_TOKEN || undefined,
    intMode: 'number',
  });
} else {
  localDb = new DatabaseSync(DB_PATH);
  localDb.exec('PRAGMA journal_mode = WAL;');
  localDb.exec('PRAGMA foreign_keys = ON;');
}

function toPlainRow(row) {
  if (!row) return undefined;
  const out = {};
  for (const key of Object.keys(row)) {
    const val = row[key];
    out[key] = typeof val === 'bigint' ? Number(val) : val;
  }
  return out;
}

export async function dbGet(sql, ...args) {
  if (IS_TURSO) {
    const rs = await tursoClient.execute({ sql, args });
    return toPlainRow(rs.rows[0]);
  }
  const row = localDb.prepare(sql).get(...args);
  return toPlainRow(row);
}

export async function dbAll(sql, ...args) {
  if (IS_TURSO) {
    const rs = await tursoClient.execute({ sql, args });
    return rs.rows.map(toPlainRow);
  }
  return localDb.prepare(sql).all(...args).map(toPlainRow);
}

export async function dbRun(sql, ...args) {
  if (IS_TURSO) {
    const rs = await tursoClient.execute({ sql, args });
    return {
      changes: Number(rs.rowsAffected ?? 0),
      lastInsertRowid: rs.lastInsertRowid != null ? Number(rs.lastInsertRowid) : 0,
    };
  }
  const rs = localDb.prepare(sql).run(...args);
  return {
    changes: Number(rs.changes ?? 0),
    lastInsertRowid: rs.lastInsertRowid != null ? Number(rs.lastInsertRowid) : 0,
  };
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner',
    token_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    last_login_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS refresh_tokens (
    jti TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL,
    user_agent TEXT DEFAULT '',
    ip TEXT DEFAULT '',
    expires_at TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS security_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event TEXT NOT NULL,
    email TEXT DEFAULT '',
    ip TEXT DEFAULT '',
    user_agent TEXT DEFAULT '',
    detail TEXT DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS campaigns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    company_name TEXT NOT NULL DEFAULT '',
    sector TEXT NOT NULL DEFAULT 'Lojistik',
    keywords TEXT NOT NULL DEFAULT 'lojistik, nakliye, taşımacılık, antrepo',
    cities TEXT NOT NULL DEFAULT 'İstanbul, Kocaeli, İzmir',
    subject TEXT NOT NULL,
    body_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'paused',
    schedule_mode TEXT NOT NULL DEFAULT 'interval',
    interval_minutes INTEGER NOT NULL DEFAULT 15,
    daily_limit INTEGER NOT NULL DEFAULT 40,
    send_window_start TEXT NOT NULL DEFAULT '09:00',
    send_window_end TEXT NOT NULL DEFAULT '18:00',
    start_date TEXT,
    end_date TEXT,
    single_send_only INTEGER NOT NULL DEFAULT 1,
    auto_discover INTEGER NOT NULL DEFAULT 1,
    auto_discover_interval_hours INTEGER NOT NULL DEFAULT 24,
    last_discovery_at TEXT,
    last_sent_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    company_name TEXT NOT NULL,
    email TEXT NOT NULL,
    website TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    city TEXT DEFAULT '',
    sector TEXT DEFAULT '',
    source TEXT NOT NULL DEFAULT 'manual',
    mx_verified INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    scheduled_for TEXT,
    sent_at TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
    UNIQUE(campaign_id, email)
  )`,
  `CREATE TABLE IF NOT EXISTS scheduled_slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    run_at TEXT NOT NULL,
    batch_size INTEGER NOT NULL DEFAULT 15,
    spacing_seconds INTEGER NOT NULL DEFAULT 30,
    note TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    sent_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS dispatch_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    campaign_name TEXT NOT NULL,
    lead_id INTEGER,
    company_name TEXT NOT NULL,
    recipient_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    body_preview TEXT NOT NULL,
    status TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'dry_run',
    message_id TEXT,
    error_message TEXT,
    sent_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS suppression_list (
    email TEXT PRIMARY KEY,
    reason TEXT DEFAULT 'Abonelikten çıktı',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS discovery_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id INTEGER NOT NULL,
    keywords TEXT NOT NULL,
    cities TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    sites_scanned INTEGER NOT NULL DEFAULT 0,
    leads_found INTEGER NOT NULL DEFAULT 0,
    duplicates_skipped INTEGER NOT NULL DEFAULT 0,
    log_summary TEXT DEFAULT '',
    started_at TEXT NOT NULL,
    finished_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS ping_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_url TEXT NOT NULL,
    status_code INTEGER NOT NULL DEFAULT 0,
    ok INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'auto',
    error_message TEXT DEFAULT '',
    pinged_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_leads_campaign_status ON leads(campaign_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(email)`,
  `CREATE INDEX IF NOT EXISTS idx_dispatch_sent_at ON dispatch_logs(sent_at)`,
  `CREATE INDEX IF NOT EXISTS idx_slots_status_run_at ON scheduled_slots(status, run_at)`,
  `CREATE INDEX IF NOT EXISTS idx_security_logs_created ON security_logs(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_ping_logs_pinged_at ON ping_logs(pinged_at)`,
];

const renderAutoUrl = process.env.RENDER_EXTERNAL_URL
  ? `${process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '')}/api/ping`
  : '';

const DEFAULT_SETTINGS = {
  smtp_provider: 'gmail',
  smtp_host: 'smtp.gmail.com',
  smtp_port: 587,
  smtp_secure: false,
  smtp_user: '',
  smtp_pass: '',
  from_name: '',
  from_email: '',
  reply_to: '',
  scheduler_enabled: true,
  global_daily_limit: 50,
  include_unsubscribe_footer: true,
  unsubscribe_text:
    'Bu bilgilendirme e-postasını almak istemiyorsanız bu mesaja "İPTAL" yazarak yanıt verebilirsiniz; adresiniz listeden otomatik çıkarılır.',
  keepalive_enabled: Boolean(renderAutoUrl),
  keepalive_url: renderAutoUrl,
  keepalive_interval_minutes: 10,
  keepalive_run_scheduler: true,
};

let initializedPromise = null;

export async function initDatabase() {
  if (initializedPromise) return initializedPromise;
  initializedPromise = (async () => {
    if (IS_TURSO) {
      await tursoClient.batch(SCHEMA_STATEMENTS, 'write');
    } else {
      for (const stmt of SCHEMA_STATEMENTS) {
        localDb.exec(stmt);
      }
    }

    // Safe additive schema migrations for existing local & Turso databases
    const migrations = [
      `ALTER TABLE campaigns ADD COLUMN countries TEXT NOT NULL DEFAULT 'TR'`,
      `ALTER TABLE leads ADD COLUMN country TEXT NOT NULL DEFAULT 'TR'`,
      `ALTER TABLE leads ADD COLUMN quality_score INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE discovery_runs ADD COLUMN countries TEXT NOT NULL DEFAULT 'TR'`,
    ];
    for (const sql of migrations) {
      try {
        await dbRun(sql);
      } catch {
        // Column already exists
      }
    }

    for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
      await dbRun('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', key, JSON.stringify(val));
    }

    // Recover any leads left in 'sending' status after an unexpected process restart (preserving 'scheduled')
    await dbRun(
      `UPDATE leads
       SET status = CASE WHEN scheduled_for IS NOT NULL AND scheduled_for != '' THEN 'scheduled' ELSE 'pending' END
       WHERE status = 'sending'`
    ).catch(() => {});

    // One-time Render keep-alive bootstrap (never overrides explicit user disable after first boot!)
    if (renderAutoUrl) {
      const bootstrapped = await dbGet(
        `SELECT value FROM settings WHERE key = 'keepalive_render_bootstrapped'`
      );
      if (!bootstrapped) {
        const existingUrl = await dbGet(`SELECT value FROM settings WHERE key = 'keepalive_url'`);
        const parsed = existingUrl ? JSON.parse(existingUrl.value || '""') : '';
        if (!parsed) {
          await dbRun(
            `INSERT INTO settings (key, value) VALUES ('keepalive_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
            JSON.stringify(renderAutoUrl)
          );
          await dbRun(
            `INSERT INTO settings (key, value) VALUES ('keepalive_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`
          );
        }
        await dbRun(
          `INSERT INTO settings (key, value) VALUES ('keepalive_render_bootstrapped', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        );
      }
    }

    const row = await dbGet('SELECT COUNT(*) AS count FROM campaigns');
    if (Number(row?.count || 0) === 0) {
      const now = new Date().toISOString();
      await dbRun(
        `INSERT INTO campaigns (
          name, company_name, sector, keywords, cities, subject, body_text,
          status, schedule_mode, interval_minutes, daily_limit,
          send_window_start, send_window_end, single_send_only,
          auto_discover, auto_discover_interval_hours, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        'Lojistik İş Birliği',
        '',
        'Lojistik ve Taşımacılık',
        'lojistik, nakliye, uluslararası taşımacılık, kargo, antrepo, gümrük',
        'İstanbul, Kocaeli, İzmir',
        '{{firma_adi}} — Taşımacılık ve Lojistik Çözüm Ortaklığı',
        `Merhaba {{firma_adi}} Yetkilisi,

{{sehir}} bölgesindeki sevkiyat ve taşımacılık süreçleriniz için çözüm ortağı olmak isteriz. Karayolu, parsiyel ve depolama operasyonlarında düzenli hat ve rekabetçi navlun desteği sağlıyoruz.

Uygun görürseniz mevcut hatlarınız için güncel fiyat teklifimizi paylaşabiliriz.

İyi çalışmalar dileriz,
{{gonderen_adi}}`,
        'paused',
        'interval',
        15,
        40,
        '09:00',
        '18:00',
        1,
        1,
        24,
        now,
        now
      );
    }
  })();

  return initializedPromise;
}

export async function getSettings() {
  const rows = await dbAll('SELECT key, value FROM settings');
  const result = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    try {
      result[row.key] = JSON.parse(row.value);
    } catch {
      result[row.key] = row.value;
    }
  }
  if (result.smtp_pass) {
    result.smtp_pass = decryptSecret(result.smtp_pass, DATA_DIR);
  }
  return result;
}

export async function getPublicSettings() {
  const full = await getSettings();
  return {
    ...full,
    smtp_pass: '',
    smtp_pass_configured: Boolean(full.smtp_pass),
  };
}

function sanitizeSettingValue(key, val) {
  switch (key) {
    case 'smtp_port': {
      const n = Math.round(Number(val));
      return Number.isFinite(n) ? Math.max(1, Math.min(65535, n)) : 587;
    }
    case 'global_daily_limit': {
      const n = Math.round(Number(val));
      return Number.isFinite(n) ? Math.max(1, Math.min(5000, n)) : 50;
    }
    case 'keepalive_interval_minutes': {
      const n = Math.round(Number(val));
      return Number.isFinite(n) ? Math.max(1, Math.min(1440, n)) : 10;
    }
    case 'smtp_secure':
    case 'scheduler_enabled':
    case 'include_unsubscribe_footer':
    case 'keepalive_enabled':
    case 'keepalive_run_scheduler':
      return Boolean(val);
    default:
      return String(val ?? '').trim();
  }
}

export async function saveSettings(partial) {
  for (const [key, val] of Object.entries(partial)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    if (key === 'smtp_pass') {
      if (!val) continue;
      const encrypted = encryptSecret(String(val), DATA_DIR);
      await dbRun(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        key,
        JSON.stringify(encrypted)
      );
      continue;
    }
    const cleanVal = sanitizeSettingValue(key, val);
    await dbRun(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      JSON.stringify(cleanVal)
    );
  }
  return getPublicSettings();
}

export async function logSecurityEvent({ event, email = '', ip = '', userAgent = '', detail = '' }) {
  await dbRun(
    `INSERT INTO security_logs (event, email, ip, user_agent, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    String(event),
    String(email).toLowerCase(),
    String(ip).slice(0, 80),
    String(userAgent).slice(0, 220),
    String(detail).slice(0, 300),
    new Date().toISOString()
  );
  // Keep security_logs bounded (latest 500 entries)
  await dbRun(
    `DELETE FROM security_logs WHERE id NOT IN (SELECT id FROM security_logs ORDER BY id DESC LIMIT 500)`
  ).catch(() => {});
}

export async function isEmailSuppressed(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return true;
  const row = await dbGet('SELECT email FROM suppression_list WHERE LOWER(email) = ?', normalized);
  return Boolean(row);
}

export async function hasEverBeenSent(email, campaignId = null) {
  const normalized = String(email || '').trim().toLowerCase();
  if (campaignId != null) {
    const row = await dbGet(
      `SELECT id FROM dispatch_logs
       WHERE LOWER(recipient_email) = ? AND campaign_id = ? AND status = 'sent'
       LIMIT 1`,
      normalized,
      campaignId
    );
    return Boolean(row);
  }
  const row = await dbGet(
    `SELECT id FROM dispatch_logs
     WHERE LOWER(recipient_email) = ? AND status = 'sent'
     LIMIT 1`,
    normalized
  );
  return Boolean(row);
}
