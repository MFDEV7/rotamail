import { dbAll, dbGet, dbRun, getSettings } from './db.mjs';
import { dispatchEmailToLead } from './mailer.mjs';
import { activeDiscoveryState, runLeadDiscovery } from './leadFinder.mjs';

let timerHandle = null;
let tickInFlight = false;
let consecutiveSmtpFailures = 0;

export const schedulerState = {
  started: false,
  lastTickAt: null,
  lastAction: 'Beklemede',
  lastSentAt: null,
  consecutiveFailures: 0,
};

function parseHHMM(hhmm, fallbackMinutes) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallbackMinutes;
  return h * 60 + m;
}

function getIstanbulNowMinutes(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Istanbul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return h * 60 + m;
}

function isWithinSendWindow(startStr, endStr, now = new Date()) {
  const currentMins = getIstanbulNowMinutes(now);
  const startMins = parseHHMM(startStr, 9 * 60);
  const endMins = parseHHMM(endStr, 18 * 60);
  if (startMins <= endMins) {
    return currentMins >= startMins && currentMins <= endMins;
  }
  return currentMins >= startMins || currentMins <= endMins;
}

async function getTodaySentCount(campaignId = null) {
  // Explicit +3 hours (Europe/Istanbul) so Turso (UTC) and local SQLite match identically
  if (campaignId != null) {
    const row = await dbGet(
      `SELECT COUNT(*) AS count FROM dispatch_logs
       WHERE campaign_id = ?
         AND date(sent_at, '+3 hours') = date('now', '+3 hours')
         AND status = 'sent'`,
      campaignId
    );
    return Number(row?.count || 0);
  }
  const row = await dbGet(
    `SELECT COUNT(*) AS count FROM dispatch_logs
     WHERE date(sent_at, '+3 hours') = date('now', '+3 hours')
       AND status = 'sent'`
  );
  return Number(row?.count || 0);
}

export function resetSchedulerFailureBreaker() {
  consecutiveSmtpFailures = 0;
  schedulerState.consecutiveFailures = 0;
}

function trackDispatchOutcome(res) {
  if (res.status === 'sent') {
    consecutiveSmtpFailures = 0;
    schedulerState.consecutiveFailures = 0;
  } else if (res.status === 'failed') {
    consecutiveSmtpFailures += 1;
    schedulerState.consecutiveFailures = consecutiveSmtpFailures;
  }
}

export async function runSchedulerTick() {
  if (tickInFlight) return { skipped: true, reason: 'tick already running' };
  tickInFlight = true;
  const now = new Date();
  schedulerState.lastTickAt = now.toISOString();

  try {
    const settings = await getSettings();
    if (!settings.scheduler_enabled) {
      schedulerState.lastAction = 'Zamanlayıcı kullanıcı tarafından duraklatıldı';
      return { ok: true, action: 'paused' };
    }

    if (consecutiveSmtpFailures >= 3) {
      schedulerState.lastAction =
        'Üst üste 3 SMTP hatası alındı; alıcıları korumak için duraklatıldı. Ayarlar → SMTP bağlantısını kontrol et.';
      return { ok: false, action: 'smtp_circuit_breaker' };
    }

    const globalToday = await getTodaySentCount();
    const globalLimit = Number(settings.global_daily_limit) || 50;
    if (globalToday >= globalLimit) {
      schedulerState.lastAction = `Günlük genel limit doldu (${globalToday}/${globalLimit})`;
      return { ok: true, action: 'global_limit_reached' };
    }

    // 1. Individually date-scheduled leads (only on active campaigns)
    const dueLead = await dbGet(
      `SELECT l.*
       FROM leads l
       JOIN campaigns c ON c.id = l.campaign_id
       WHERE c.status = 'active'
         AND l.status IN ('pending', 'scheduled')
         AND l.scheduled_for IS NOT NULL
         AND l.scheduled_for != ''
         AND datetime(l.scheduled_for) <= datetime(?)
       ORDER BY datetime(l.scheduled_for) ASC
       LIMIT 1`,
      now.toISOString()
    );

    if (dueLead) {
      const campaign = await dbGet('SELECT * FROM campaigns WHERE id = ?', dueLead.campaign_id);
      if (campaign) {
        const res = await dispatchEmailToLead({ campaign, lead: dueLead });
        trackDispatchOutcome(res);
        if (res.status === 'sent') schedulerState.lastSentAt = now.toISOString();
        schedulerState.lastAction = `Tarih planlı gönderim: ${dueLead.company_name} (${res.status})`;
        return { ok: true, action: 'lead_scheduled_send', result: res };
      }
    }

    // 2. Calendar scheduled_slots (iterate all due slots so one slot's spacing never starves others!)
    const dueSlots = await dbAll(
      `SELECT s.*
       FROM scheduled_slots s
       JOIN campaigns c ON c.id = s.campaign_id
       WHERE c.status = 'active'
         AND s.status IN ('pending', 'running')
         AND datetime(s.run_at) <= datetime(?)
       ORDER BY datetime(s.run_at) ASC
       LIMIT 25`,
      now.toISOString()
    );

    const campaignsWithActiveDueSlot = new Set();

    for (const dueSlot of dueSlots) {
      const campaign = await dbGet('SELECT * FROM campaigns WHERE id = ?', dueSlot.campaign_id);
      if (!campaign) {
        await dbRun(`UPDATE scheduled_slots SET status = 'cancelled' WHERE id = ?`, dueSlot.id);
        continue;
      }

      if (dueSlot.sent_count >= dueSlot.batch_size) {
        await dbRun(`UPDATE scheduled_slots SET status = 'completed' WHERE id = ?`, dueSlot.id);
        schedulerState.lastAction = `Takvim oturumu #${dueSlot.id} tamamlandı`;
        continue;
      }

      if (dueSlot.status === 'pending') {
        await dbRun(`UPDATE scheduled_slots SET status = 'running' WHERE id = ?`, dueSlot.id);
      }

      const lastSentMs = campaign.last_sent_at ? new Date(campaign.last_sent_at).getTime() : 0;
      const spacingMs = Math.max(10, Number(dueSlot.spacing_seconds) || 30) * 1000;
      if (now.getTime() - lastSentMs < spacingMs) {
        // Respect this slot's spacing without starving other due slots,
        // and reserve this campaign so interval mode cannot steal its turn and reset last_sent_at
        campaignsWithActiveDueSlot.add(campaign.id);
        continue;
      }

      const nextLead = await dbGet(
        `SELECT * FROM leads
         WHERE campaign_id = ?
           AND status = 'pending'
           AND (scheduled_for IS NULL OR scheduled_for = '')
         ORDER BY id ASC
         LIMIT 1`,
        campaign.id
      );

      if (!nextLead) {
        await dbRun(`UPDATE scheduled_slots SET status = 'completed' WHERE id = ?`, dueSlot.id);
        schedulerState.lastAction = `Takvim oturumu #${dueSlot.id}: bekleyen firma kalmadı`;
        continue;
      }

      const res = await dispatchEmailToLead({ campaign, lead: nextLead });
      trackDispatchOutcome(res);
      const newCount = res.status === 'sent' ? dueSlot.sent_count + 1 : dueSlot.sent_count;
      const done = newCount >= dueSlot.batch_size;
      await dbRun(
        `UPDATE scheduled_slots SET sent_count = ?, status = ? WHERE id = ?`,
        newCount,
        done ? 'completed' : 'running',
        dueSlot.id
      );
      if (res.status === 'sent') schedulerState.lastSentAt = now.toISOString();
      schedulerState.lastAction = `Takvim oturumu #${dueSlot.id}: ${nextLead.company_name} (${newCount}/${dueSlot.batch_size})`;
      return { ok: true, action: 'slot_send', result: res };
    }

    // 3. Active interval-mode campaigns
    const activeCampaigns = await dbAll(
      `SELECT * FROM campaigns
       WHERE status = 'active' AND schedule_mode IN ('interval', 'both')
       ORDER BY COALESCE(last_sent_at, '1970-01-01') ASC`
    );

    for (const campaign of activeCampaigns) {
      if (campaignsWithActiveDueSlot.has(campaign.id)) continue;
      if (campaign.start_date && new Date(campaign.start_date) > now) continue;
      if (campaign.end_date && new Date(campaign.end_date) < now) continue;
      if (!isWithinSendWindow(campaign.send_window_start, campaign.send_window_end, now)) continue;

      const campToday = await getTodaySentCount(campaign.id);
      if (campToday >= (Number(campaign.daily_limit) || 40)) continue;

      const intervalMs = Math.max(1, Number(campaign.interval_minutes) || 15) * 60 * 1000;
      const lastSentMs = campaign.last_sent_at ? new Date(campaign.last_sent_at).getTime() : 0;
      if (now.getTime() - lastSentMs < intervalMs) continue;

      const pendingRow = await dbGet(
        `SELECT COUNT(*) AS count FROM leads
         WHERE campaign_id = ?
           AND status = 'pending'
           AND (scheduled_for IS NULL OR scheduled_for = '')`,
        campaign.id
      );
      const pendingCount = Number(pendingRow?.count || 0);

      if (pendingCount < 5 && campaign.auto_discover) {
        const runningState = activeDiscoveryState.get(campaign.id);
        const isRunning = runningState && runningState.status === 'running';
        const lastDiscMs = campaign.last_discovery_at
          ? new Date(campaign.last_discovery_at).getTime()
          : 0;
        const discIntervalMs =
          Math.max(1, Number(campaign.auto_discover_interval_hours) || 24) * 3600 * 1000;

        if (!isRunning && now.getTime() - lastDiscMs >= discIntervalMs && String(campaign.keywords || '').trim()) {
          // Stamp last_discovery_at up-front so failed/empty auto-discoveries never infinite-loop every 15s
          await dbRun(
            `UPDATE campaigns SET last_discovery_at = ?, updated_at = ? WHERE id = ?`,
            now.toISOString(),
            now.toISOString(),
            campaign.id
          ).catch(() => {});
          schedulerState.lastAction = `${campaign.name} için otomatik piyasa taraması başlatıldı`;
          runLeadDiscovery({
            campaignId: campaign.id,
            keywords: campaign.keywords,
            cities: campaign.cities,
            countries: campaign.countries || 'TR',
            maxLeads: 30,
          }).catch(() => {});
        }
      }

      if (pendingCount === 0) continue;

      const nextLead = await dbGet(
        `SELECT * FROM leads
         WHERE campaign_id = ?
           AND status = 'pending'
           AND (scheduled_for IS NULL OR scheduled_for = '')
         ORDER BY id ASC
         LIMIT 1`,
        campaign.id
      );

      if (nextLead) {
        const res = await dispatchEmailToLead({ campaign, lead: nextLead });
        trackDispatchOutcome(res);
        if (res.status === 'sent') schedulerState.lastSentAt = now.toISOString();
        schedulerState.lastAction = `${campaign.name} → ${nextLead.company_name} (${res.status})`;
        return { ok: true, action: 'interval_send', result: res };
      }
    }

    schedulerState.lastAction =
      activeCampaigns.length > 0
        ? 'Aktif kampanyalar sonraki gönderim aralığını bekliyor'
        : 'Aktif kampanya veya zamanı gelmiş plan yok';
    return { ok: true, action: 'idle' };
  } finally {
    tickInFlight = false;
  }
}

export function startScheduler() {
  if (timerHandle) return;
  schedulerState.started = true;
  timerHandle = setInterval(() => {
    runSchedulerTick().catch((err) => {
      schedulerState.lastAction = `Zamanlayıcı hatası: ${err.message}`;
    });
  }, 15_000);
}
