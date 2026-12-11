import { DB_DRIVER, IS_TURSO, dbAll, dbRun, getSettings } from './db.mjs';
import { isSafePublicUrl, safeFetch } from './security.mjs';
import { runSchedulerTick } from './scheduler.mjs';

let pingTimer = null;
let pingInFlight = false;

export const keepAliveRuntime = {
  active: false,
  intervalMinutes: 10,
  targetUrl: '',
  nextPingAt: null,
  lastPingAt: null,
  lastOk: null,
  lastStatusCode: null,
  lastLatencyMs: null,
  lastError: null,
};

function resolvePingUrl(configuredUrl) {
  const cleaned = String(configuredUrl || '').trim();
  if (cleaned) return cleaned;

  if (process.env.RENDER_EXTERNAL_URL) {
    return `${process.env.RENDER_EXTERNAL_URL.replace(/\/+$/, '')}/api/ping`;
  }

  const port = Number(process.env.PORT) || 3847;
  return `http://127.0.0.1:${port}/api/ping`;
}

function isOwnLocalPing(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const port = String(Number(process.env.PORT) || 3847);
    return (
      (u.hostname === '127.0.0.1' || u.hostname === 'localhost') &&
      (u.port === port || (!u.port && port === '80')) &&
      (u.pathname === '/api/ping' || u.pathname === '/api/health')
    );
  } catch {
    return false;
  }
}

export async function validateKeepAliveUrl(rawUrl) {
  const cleaned = String(rawUrl ?? '').trim();
  if (!cleaned) return { ok: true, value: '' };
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return {
      ok: false,
      error: 'Keep-Alive URL geçerli bir http:// veya https:// adresi olmalıdır.',
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Keep-Alive URL yalnızca http:// veya https:// protokolünü destekler.',
    };
  }
  if (isOwnLocalPing(cleaned)) {
    return { ok: true, value: cleaned };
  }
  const safe = await isSafePublicUrl(cleaned);
  if (!safe) {
    return {
      ok: false,
      error: 'Keep-Alive URL özel/yerel ağ adreslerine yönlendirilemez (SSRF koruması).',
    };
  }
  return { ok: true, value: cleaned };
}

export async function executeKeepAlivePing(source = 'auto') {
  if (pingInFlight) {
    return { ok: false, skipped: true, error: 'Bir ping isteği zaten devam ediyor.' };
  }
  pingInFlight = true;
  const started = Date.now();
  const nowIso = new Date().toISOString();

  try {
    const settings = await getSettings();
    const targetUrl = resolvePingUrl(settings.keepalive_url);

    const ownLocal = isOwnLocalPing(targetUrl);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let statusCode = 0;
    let ok = false;
    let errorMsg = '';

    try {
      const res = await safeFetch(targetUrl, {
        method: 'GET',
        signal: controller.signal,
        allowInitialLocal: ownLocal,
        maxRedirects: 3,
        headers: {
          'User-Agent': 'RotaMail-KeepAlive/1.0',
          'X-RotaMail-Ping': source,
        },
      });
      res.body?.cancel?.().catch(() => {});
      statusCode = res.status;
      ok = res.ok;
      if (!ok) {
        errorMsg = `HTTP ${statusCode} yanıtı alındı.`;
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timeout);
    }

    const latencyMs = Date.now() - started;

    keepAliveRuntime.lastPingAt = nowIso;
    keepAliveRuntime.lastOk = ok;
    keepAliveRuntime.lastStatusCode = statusCode;
    keepAliveRuntime.lastLatencyMs = latencyMs;
    keepAliveRuntime.lastError = errorMsg || null;
    keepAliveRuntime.targetUrl = targetUrl;

    await dbRun(
      `INSERT INTO ping_logs (target_url, status_code, ok, latency_ms, source, error_message, pinged_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      targetUrl,
      statusCode,
      ok ? 1 : 0,
      latencyMs,
      source,
      errorMsg,
      nowIso
    );

    // Keep ping_logs compact (latest 100 entries)
    await dbRun(
      `DELETE FROM ping_logs WHERE id NOT IN (SELECT id FROM ping_logs ORDER BY id DESC LIMIT 100)`
    );

    if (settings.keepalive_run_scheduler) {
      runSchedulerTick().catch(() => {});
    }

    return {
      ok,
      targetUrl,
      statusCode,
      latencyMs,
      error: errorMsg || null,
      pingedAt: nowIso,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const errorMsg = err instanceof Error ? err.message : String(err);
    keepAliveRuntime.lastPingAt = nowIso;
    keepAliveRuntime.lastOk = false;
    keepAliveRuntime.lastStatusCode = 0;
    keepAliveRuntime.lastLatencyMs = latencyMs;
    keepAliveRuntime.lastError = errorMsg;

    return { ok: false, statusCode: 0, latencyMs, error: errorMsg, pingedAt: nowIso };
  } finally {
    pingInFlight = false;
  }
}

export async function reloadKeepAliveTimer() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }

  const settings = await getSettings();
  const enabled = Boolean(settings.keepalive_enabled);
  const mins = Math.max(1, Math.min(1440, Number(settings.keepalive_interval_minutes) || 10));
  const targetUrl = resolvePingUrl(settings.keepalive_url);

  keepAliveRuntime.active = enabled;
  keepAliveRuntime.intervalMinutes = mins;
  keepAliveRuntime.targetUrl = targetUrl;

  if (!enabled) {
    keepAliveRuntime.nextPingAt = null;
    return keepAliveRuntime;
  }

  const intervalMs = mins * 60 * 1000;
  keepAliveRuntime.nextPingAt = new Date(Date.now() + intervalMs).toISOString();

  pingTimer = setInterval(() => {
    keepAliveRuntime.nextPingAt = new Date(Date.now() + intervalMs).toISOString();
    executeKeepAlivePing('auto').catch(() => {});
  }, intervalMs);
  pingTimer.unref?.();

  return keepAliveRuntime;
}

export async function getKeepAliveOverview() {
  const settings = await getSettings();
  const logs = await dbAll('SELECT * FROM ping_logs ORDER BY id DESC LIMIT 20');
  const renderExternalUrl = process.env.RENDER_EXTERNAL_URL || '';
  const hasCronSecret = Boolean(process.env.CRON_SECRET);

  return {
    config: {
      keepalive_enabled: Boolean(settings.keepalive_enabled),
      keepalive_url: String(settings.keepalive_url || ''),
      keepalive_interval_minutes: Math.max(
        1,
        Math.min(1440, Number(settings.keepalive_interval_minutes) || 10)
      ),
      keepalive_run_scheduler: Boolean(settings.keepalive_run_scheduler),
    },
    runtime: {
      ...keepAliveRuntime,
      effectiveUrl: resolvePingUrl(settings.keepalive_url),
    },
    environment: {
      dbDriver: DB_DRIVER,
      isTurso: IS_TURSO,
      isRender: Boolean(process.env.RENDER || renderExternalUrl),
      renderExternalUrl,
      hasCronSecret,
    },
    logs,
  };
}
