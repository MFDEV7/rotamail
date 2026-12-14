import nodemailer from 'nodemailer';
import { dbGet, dbRun, getSettings, hasEverBeenSent, isEmailSuppressed } from './db.mjs';
import { COUNTRY_BY_CODE } from './globalCatalog.mjs';

export const SMTP_PRESETS = {
  brevo_api: {
    label: 'Brevo HTTPS API (300/gün Ücretsiz · Render)',
    host: 'https://api.brevo.com/v3/smtp/email',
    port: 443,
    secure: true,
    transport: 'https_api',
  },
  resend_api: {
    label: 'Resend HTTPS API (100/gün Ücretsiz · Render)',
    host: 'https://api.resend.com/emails',
    port: 443,
    secure: true,
    transport: 'https_api',
  },
  gmail: {
    label: 'Gmail / Google Workspace (SMTP)',
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    transport: 'smtp',
  },
  yandex: {
    label: 'Yandex Mail (SMTP)',
    host: 'smtp.yandex.com',
    port: 465,
    secure: true,
    transport: 'smtp',
  },
  outlook: {
    label: 'Outlook / Hotmail / Office 365 (SMTP)',
    host: 'smtp-mail.outlook.com',
    port: 587,
    secure: false,
    transport: 'smtp',
  },
  custom: {
    label: 'Özel Kurumsal SMTP (cPanel / Plesk / Mail Sunucusu)',
    host: '',
    port: 587,
    secure: false,
    transport: 'smtp',
  },
};

export function isHttpsApiProvider(provider) {
  return provider === 'brevo_api' || provider === 'resend_api';
}

export function isMailTransportConfigured(settings) {
  if (!settings) return false;
  const hasSecret = Boolean(settings.smtp_pass || settings.smtp_pass_configured);
  if (isHttpsApiProvider(settings.smtp_provider)) {
    const sender = String(settings.from_email || settings.smtp_user || '').trim();
    return Boolean(hasSecret && isSingleEmailAddress(sender));
  }
  return Boolean(settings.smtp_host && settings.smtp_user && hasSecret);
}

export function renderTemplate(template, vars) {
  const out = String(template || '');
  const countryMeta = vars.country ? COUNTRY_BY_CODE.get(String(vars.country).toUpperCase()) : null;
  const replacements = {
    firma_adi: String(vars.company_name || 'Değerli İş Ortağımız'),
    sehir: String(vars.city || 'bölgeniz'),
    ulke: String(countryMeta?.name || vars.country || ''),
    sektor: String(vars.sector || 'sektörünüz'),
    gonderen_adi: String(vars.sender_name || 'Ekibimiz'),
    website: String(vars.website || ''),
    tarih: new Date().toLocaleDateString('tr-TR', {
      timeZone: 'Europe/Istanbul',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    }),
  };

  // Single-pass callback prevents JS $&/$' replacement corruption AND second-order {{token}} injection
  return out.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (match, rawKey) => {
    const key = String(rawKey).toLowerCase();
    return Object.prototype.hasOwnProperty.call(replacements, key) ? replacements[key] : match;
  });
}

function sanitizeHeaderValue(val) {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

function isSingleEmailAddress(val) {
  const s = String(val || '').trim();
  return /^[^\s@,;<>"'\r\n]+@[^\s@,;<>"'\r\n]+\.[^\s@,;<>"'\r\n]{2,}$/.test(s);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildEmailBodies(bodyText, settings) {
  let plain = String(bodyText || '').trim();
  if (settings.include_unsubscribe_footer && settings.unsubscribe_text) {
    plain += `\n\n---\n${settings.unsubscribe_text}`;
  }

  const paragraphs = plain
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p style="margin:0 0 14px 0;line-height:1.6;">${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`
    )
    .join('');

  const html = `<!doctype html>
<html lang="tr">
<body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#1f2328;margin:0;padding:16px;">
  <div style="max-width:620px;">
    ${paragraphs}
  </div>
</body>
</html>`;

  return { plain, html };
}

function createTransporter(cfg) {
  const host = String(cfg.smtp_host || '').trim();
  const user = String(cfg.smtp_user || '').trim();
  let pass = String(cfg.smtp_pass || '').trim();
  // Gmail App Passwords are often pasted with spaces ("xxxx xxxx xxxx xxxx")
  if (cfg.smtp_provider === 'gmail' || host.includes('gmail.com')) {
    pass = pass.replace(/\s+/g, '');
  }
  return nodemailer.createTransport({
    host,
    port: Number(cfg.smtp_port) || 587,
    secure: Boolean(cfg.smtp_secure),
    auth: { user, pass },
    connectionTimeout: 12000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    dnsTimeout: 10000,
  });
}

const inFlightDispatches = new Set();

function buildFromAddress(settings) {
  const fromEmail = sanitizeHeaderValue(settings.from_email || settings.smtp_user);
  const cleanName = sanitizeHeaderValue(settings.from_name);
  return cleanName ? { name: cleanName, address: fromEmail } : fromEmail;
}

function getApiBaseUrl(provider) {
  if (process.env.ROTAMAIL_TEST_API_OVERRIDE === '1') {
    if (provider === 'brevo_api' && process.env.BREVO_API_BASE) {
      return process.env.BREVO_API_BASE.replace(/\/+$/, '');
    }
    if (provider === 'resend_api' && process.env.RESEND_API_BASE) {
      return process.env.RESEND_API_BASE.replace(/\/+$/, '');
    }
  }
  return provider === 'brevo_api' ? 'https://api.brevo.com/v3' : 'https://api.resend.com';
}

async function fetchJsonApi(url, { method = 'GET', headers = {}, body = null, timeoutMs = 20000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body != null ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json, text };
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('HTTPS e-posta API isteği zaman aşımına uğradı (20 sn).');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function getApiKeyFromSettings(settings) {
  return String(settings.smtp_pass || '').trim();
}

function getSenderFromSettings(settings) {
  const fromEmail = sanitizeHeaderValue(settings.from_email || settings.smtp_user);
  const fromName = sanitizeHeaderValue(settings.from_name);
  const replyTo = sanitizeHeaderValue(settings.reply_to || fromEmail);
  return { fromEmail, fromName, replyTo };
}

async function verifyHttpsApiConnection(settings) {
  const provider = settings.smtp_provider;
  const apiKey = getApiKeyFromSettings(settings);
  const { fromEmail } = getSenderFromSettings(settings);

  if (!apiKey) {
    throw new Error(
      provider === 'brevo_api'
        ? 'Brevo API anahtarı gerekli (xkeysib-... ile başlayan API anahtarını girin).'
        : 'Resend API anahtarı gerekli (re_... ile başlayan API anahtarını girin).'
    );
  }
  if (!isSingleEmailAddress(fromEmail)) {
    throw new Error('Geçerli bir Gönderen E-posta Adresi girin (ör. info@sirketin.com).');
  }

  const base = getApiBaseUrl(provider);

  if (provider === 'brevo_api') {
    if (/^xsmtpsib-/i.test(apiKey)) {
      throw new Error(
        'Girdiğiniz anahtar SMTP şifresi (xsmtpsib-...). HTTPS API için Brevo → SMTP & API → API Keys sekmesinden "xkeysib-..." ile başlayan API anahtarını alın.'
      );
    }
    if (!/^xkeysib-/i.test(apiKey) && process.env.ROTAMAIL_TEST_API_OVERRIDE !== '1') {
      throw new Error(
        'Brevo API anahtarı "xkeysib-" ile başlamalıdır (Brevo → SMTP & API → API Keys).'
      );
    }
    const res = await fetchJsonApi(`${base}/account`, {
      method: 'GET',
      headers: {
        'api-key': apiKey,
        accept: 'application/json',
      },
    });
    if (!res.ok) {
      const apiMsg = res.json?.message || res.text.slice(0, 180) || `HTTP ${res.status}`;
      if (res.status === 401) {
        throw new Error(`Brevo API anahtarı geçersiz (${apiMsg}).`);
      }
      throw new Error(`Brevo API doğrulama hatası (HTTP ${res.status}): ${apiMsg}`);
    }
    const acctEmail = res.json?.email ? ` (${res.json.email})` : '';
    return {
      ok: true,
      message: `Brevo HTTPS API (Port 443) bağlantısı doğrulandı${acctEmail}. Gönderen: ${fromEmail}`,
    };
  }

  // resend_api
  if (!/^re_/i.test(apiKey) && process.env.ROTAMAIL_TEST_API_OVERRIDE !== '1') {
    throw new Error('Resend API anahtarı "re_" ile başlamalıdır (resend.com/api-keys).');
  }
  const res = await fetchJsonApi(`${base}/domains`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    const apiMsg = String(res.json?.message || res.text.slice(0, 180) || `HTTP ${res.status}`);
    // Resend "Sending access" scoped API keys legitimately return 401 on GET /domains
    if (res.status === 401 && /restricted to only send/i.test(apiMsg)) {
      return {
        ok: true,
        message: `Resend gönderim yetkili HTTPS API (Port 443) anahtarı doğrulandı. Gönderen: ${fromEmail}`,
      };
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Resend API anahtarı geçersiz (${apiMsg}).`);
    }
    throw new Error(`Resend API doğrulama hatası (HTTP ${res.status}): ${apiMsg}`);
  }
  return {
    ok: true,
    message: `Resend HTTPS API (Port 443) bağlantısı doğrulandı. Gönderen: ${fromEmail}`,
  };
}

async function deliverViaHttpsApi(settings, { to, toName = '', subject, plain, html, headers = {} }) {
  const provider = settings.smtp_provider;
  const apiKey = getApiKeyFromSettings(settings);
  const { fromEmail, fromName, replyTo } = getSenderFromSettings(settings);

  if (!apiKey || !isSingleEmailAddress(fromEmail)) {
    throw new Error(
      'Gönderim için önce Ayarlar sekmesinden geçerli API anahtarı ve Gönderen Adres girip kaydedin.'
    );
  }

  const base = getApiBaseUrl(provider);

  if (provider === 'brevo_api') {
    const sender = fromName ? { name: fromName, email: fromEmail } : { email: fromEmail };
    const cleanToName = sanitizeHeaderValue(toName);
    const toObj = cleanToName ? { email: to, name: cleanToName } : { email: to };
    const payload = {
      sender,
      to: [toObj],
      subject,
      htmlContent: html,
      textContent: plain,
    };
    if (isSingleEmailAddress(replyTo)) {
      payload.replyTo = fromName ? { name: fromName, email: replyTo } : { email: replyTo };
    }
    if (headers && Object.keys(headers).length > 0) {
      payload.headers = headers;
    }

    const res = await fetchJsonApi(`${base}/smtp/email`, {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: payload,
    });
    if (!res.ok) {
      const apiMsg = res.json?.message || res.text.slice(0, 220) || `HTTP ${res.status}`;
      throw new Error(`Brevo API gönderim hatası (HTTP ${res.status}): ${apiMsg}`);
    }
    return { messageId: String(res.json?.messageId || '') };
  }

  // resend_api
  const safeFromName = fromName.replace(/["<>]/g, '').trim();
  const fromFormatted = safeFromName ? `${safeFromName} <${fromEmail}>` : fromEmail;
  const payload = {
    from: fromFormatted,
    to: [to],
    subject,
    html,
    text: plain,
  };
  if (isSingleEmailAddress(replyTo)) {
    payload.reply_to = replyTo;
  }
  if (headers && Object.keys(headers).length > 0) {
    payload.headers = headers;
  }

  const res = await fetchJsonApi(`${base}/emails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: payload,
  });
  if (!res.ok) {
    const apiMsg = res.json?.message || res.text.slice(0, 220) || `HTTP ${res.status}`;
    throw new Error(`Resend API gönderim hatası (HTTP ${res.status}): ${apiMsg}`);
  }
  return { messageId: String(res.json?.id || '') };
}

async function deliverEmailMessage(settings, { to, toName = '', subject, plain, html, headers = {} }) {
  if (isHttpsApiProvider(settings.smtp_provider)) {
    return deliverViaHttpsApi(settings, { to, toName, subject, plain, html, headers });
  }

  if (!settings.smtp_host || !settings.smtp_user || !settings.smtp_pass) {
    throw new Error('Gönderim için önce Ayarlar → E-posta Hesabı sekmesinden bilgilerinizi girip kaydedin.');
  }

  const transporter = createTransporter(settings);
  const { fromEmail, replyTo } = getSenderFromSettings(settings);
  try {
    const info = await transporter.sendMail({
      from: buildFromAddress(settings),
      to,
      replyTo: isSingleEmailAddress(replyTo) ? replyTo : fromEmail,
      subject,
      text: plain,
      html,
      headers,
    });
    return { messageId: info.messageId || '' };
  } finally {
    transporter.close();
  }
}

export async function verifySmtpConnection(override = null) {
  const cleaned = { ...(override || {}) };
  if (!cleaned.smtp_pass) {
    delete cleaned.smtp_pass;
  }
  const settings = { ...(await getSettings()), ...cleaned };
  if (isHttpsApiProvider(settings.smtp_provider)) {
    return verifyHttpsApiConnection(settings);
  }
  if (!settings.smtp_host || !settings.smtp_user || !settings.smtp_pass) {
    throw new Error('SMTP sunucusu, kullanıcı adı ve şifre (veya Uygulama Şifresi) gerekli.');
  }
  const transporter = createTransporter(settings);
  try {
    await transporter.verify();
    return { ok: true, message: `${settings.smtp_host}:${settings.smtp_port} bağlantısı doğrulandı.` };
  } finally {
    transporter.close();
  }
}

export async function sendTestEmail({ toEmail, campaignId = null }) {
  const settings = await getSettings();
  const cleanTo = sanitizeHeaderValue(toEmail);
  if (!isSingleEmailAddress(cleanTo)) {
    throw new Error('Geçerli tek bir test e-posta adresi girin.');
  }

  let subject = 'RotaMail Test E-postası';
  let body =
    'Bu e-posta, RotaMail otomasyon panelinizin gönderim ayarlarını doğrulamak için gönderildi.\n\nBağlantınız sorunsuz çalışıyor.';

  if (campaignId) {
    const camp = await dbGet('SELECT * FROM campaigns WHERE id = ?', campaignId);
    if (camp) {
      const vars = {
        company_name: 'Örnek Alıcı Firma',
        city: (camp.cities || 'İstanbul').split(',')[0]?.trim() || 'İstanbul',
        country: (camp.countries || 'TR').split(',')[0]?.trim() || 'TR',
        sector: camp.sector,
        sender_name: camp.company_name || settings.from_name || settings.from_email || settings.smtp_user,
        website: '',
      };
      subject = sanitizeHeaderValue(renderTemplate(camp.subject, vars));
      body = renderTemplate(camp.body_text, vars);
    }
  }

  const { plain, html } = buildEmailBodies(body, settings);
  const info = await deliverEmailMessage(settings, {
    to: cleanTo,
    subject,
    plain,
    html,
  });

  return {
    ok: true,
    messageId: info.messageId,
    message: `Test e-postası ${cleanTo} adresine başarıyla gönderildi.`,
  };
}

export async function dispatchEmailToLead({ campaign, lead }) {
  const settings = await getSettings();
  const now = new Date().toISOString();
  const recipientEmail = String(lead.email || '').trim().toLowerCase();

  const leadLockKey = `lead:${lead.id}`;
  const dedupeLockKey = campaign.single_send_only
    ? `camp:${campaign.id}:${recipientEmail}`
    : null;

  if (inFlightDispatches.has(leadLockKey) || (dedupeLockKey && inFlightDispatches.has(dedupeLockKey))) {
    return { status: 'skipped', reason: 'Bu alıcıya gönderim zaten devam ediyor' };
  }

  inFlightDispatches.add(leadLockKey);
  if (dedupeLockKey) inFlightDispatches.add(dedupeLockKey);

  let claimed = false;

  try {
    // Never mutate or re-process an already delivered or in-flight lead
    if (lead.status === 'sent' || lead.status === 'sending') {
      return { status: 'skipped', reason: 'Alıcı zaten gönderildi veya işleniyor' };
    }

    if (await isEmailSuppressed(recipientEmail)) {
      await dbRun(
        `UPDATE leads SET status = 'unsubscribed' WHERE id = ? AND status NOT IN ('sent', 'sending')`,
        lead.id
      );
      await dbRun(
        `INSERT INTO dispatch_logs (
          campaign_id, campaign_name, lead_id, company_name, recipient_email,
          subject, body_preview, status, mode, error_message, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'skipped', 'live', ?, ?)`,
        campaign.id,
        campaign.name,
        lead.id,
        lead.company_name,
        recipientEmail,
        campaign.subject,
        'Kara listede olduğu için atlandı.',
        'Kara listede',
        now
      );
      return { status: 'skipped', reason: 'Kara listede' };
    }

    if (campaign.single_send_only && (await hasEverBeenSent(recipientEmail, campaign.id))) {
      await dbRun(
        `UPDATE leads SET status = 'skipped', error_message = ? WHERE id = ? AND status NOT IN ('sent', 'sending')`,
        'Tek seferlik kuralı: Daha önce gönderildi',
        lead.id
      );
      return { status: 'skipped', reason: 'Daha önce gönderildi (tek seferlik kuralı)' };
    }

    // Atomic SQL claim (includes 'skipped' so users can manually send when single_send_only is disabled)
    const claimRes = await dbRun(
      `UPDATE leads SET status = 'sending'
       WHERE id = ? AND status IN ('pending', 'scheduled', 'failed', 'skipped')`,
      lead.id
    );
    if (claimRes.changes === 0) {
      return { status: 'skipped', reason: 'Alıcı zaten gönderildi veya işleniyor' };
    }
    claimed = true;

    const vars = {
      company_name: lead.company_name,
      city: lead.city || (campaign.cities || '').split(',')[0]?.trim() || '',
      country: lead.country || 'TR',
      sector: lead.sector || campaign.sector,
      sender_name: campaign.company_name || settings.from_name || settings.from_email || settings.smtp_user,
      website: lead.website || '',
    };

    const renderedSubject = sanitizeHeaderValue(renderTemplate(campaign.subject, vars));
    const renderedBody = renderTemplate(campaign.body_text, vars);
    const { plain, html } = buildEmailBodies(renderedBody, settings);

    let smtpDelivered = false;
    let sentMessageId = '';
    try {
      const info = await deliverEmailMessage(settings, {
        to: recipientEmail,
        toName: lead.company_name,
        subject: renderedSubject,
        plain,
        html,
        headers: {
          'X-Auto-Response-Suppress': 'OOF, AutoReply',
        },
      });
      smtpDelivered = true;
      sentMessageId = info.messageId || '';
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      await dbRun(
        `UPDATE leads SET status = 'failed', error_message = ? WHERE id = ?`,
        errMsg,
        lead.id
      ).catch(() => {});
      await dbRun(
        `INSERT INTO dispatch_logs (
          campaign_id, campaign_name, lead_id, company_name, recipient_email,
          subject, body_preview, status, mode, error_message, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'failed', 'live', ?, ?)`,
        campaign.id,
        campaign.name,
        lead.id,
        lead.company_name,
        recipientEmail,
        renderedSubject,
        plain.slice(0, 1200),
        errMsg,
        now
      ).catch(() => {});
      return { status: 'failed', mode: 'live', error: errMsg };
    }

    // Once SMTP succeeded, NEVER downgrade the lead back to 'failed' or 'pending' on transient DB errors!
    if (smtpDelivered) {
      await dbRun(
        `UPDATE leads SET status = 'sent', sent_at = ?, error_message = NULL WHERE id = ?`,
        now,
        lead.id
      ).catch((dbErr) => console.error('Post-SMTP lead status update error:', dbErr));
      await dbRun(
        `UPDATE campaigns SET last_sent_at = ?, updated_at = ? WHERE id = ?`,
        now,
        now,
        campaign.id
      ).catch((dbErr) => console.error('Post-SMTP campaign timestamp update error:', dbErr));
      await dbRun(
        `INSERT INTO dispatch_logs (
          campaign_id, campaign_name, lead_id, company_name, recipient_email,
          subject, body_preview, status, mode, message_id, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', 'live', ?, ?)`,
        campaign.id,
        campaign.name,
        lead.id,
        lead.company_name,
        recipientEmail,
        renderedSubject,
        plain.slice(0, 1200),
        sentMessageId,
        now
      ).catch((dbErr) => console.error('Post-SMTP dispatch log insert error:', dbErr));

      return { status: 'sent', mode: 'live', messageId: sentMessageId };
    }
  } catch (err) {
    if (claimed) {
      const fallbackStatus = lead.scheduled_for ? 'scheduled' : 'pending';
      await dbRun(`UPDATE leads SET status = ? WHERE id = ? AND status = 'sending'`, fallbackStatus, lead.id).catch(
        () => {}
      );
    }
    throw err;
  } finally {
    inFlightDispatches.delete(leadLockKey);
    if (dedupeLockKey) inFlightDispatches.delete(dedupeLockKey);
  }
}
