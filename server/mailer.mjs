import nodemailer from 'nodemailer';
import { dbGet, dbRun, getSettings, hasEverBeenSent, isEmailSuppressed } from './db.mjs';
import { COUNTRY_BY_CODE } from './globalCatalog.mjs';

export const SMTP_PRESETS = {
  gmail: {
    label: 'Gmail / Google Workspace (Ücretsiz)',
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
  },
  yandex: {
    label: 'Yandex Mail (Ücretsiz)',
    host: 'smtp.yandex.com',
    port: 465,
    secure: true,
  },
  outlook: {
    label: 'Outlook / Hotmail / Office 365',
    host: 'smtp-mail.outlook.com',
    port: 587,
    secure: false,
  },
  custom: {
    label: 'Özel Kurumsal SMTP (cPanel / Plesk / Mail Sunucusu)',
    host: '',
    port: 587,
    secure: false,
  },
};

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

export async function verifySmtpConnection(override = null) {
  const cleaned = { ...(override || {}) };
  if (!cleaned.smtp_pass) {
    delete cleaned.smtp_pass;
  }
  const settings = { ...(await getSettings()), ...cleaned };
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

  let subject = 'RotaMail SMTP Test E-postası';
  let body =
    'Bu e-posta, RotaMail otomasyon panelinizin SMTP gönderim ayarlarını doğrulamak için gönderildi.\n\nBağlantınız sorunsuz çalışıyor.';

  if (campaignId) {
    const camp = await dbGet('SELECT * FROM campaigns WHERE id = ?', campaignId);
    if (camp) {
      const vars = {
        company_name: 'Örnek Alıcı Firma',
        city: (camp.cities || 'İstanbul').split(',')[0]?.trim() || 'İstanbul',
        country: (camp.countries || 'TR').split(',')[0]?.trim() || 'TR',
        sector: camp.sector,
        sender_name: camp.company_name || settings.from_name || settings.smtp_user,
        website: '',
      };
      subject = sanitizeHeaderValue(renderTemplate(camp.subject, vars));
      body = renderTemplate(camp.body_text, vars);
    }
  }

  const { plain, html } = buildEmailBodies(body, settings);

  if (!settings.smtp_host || !settings.smtp_user || !settings.smtp_pass) {
    throw new Error('Gerçek test maili göndermek için önce SMTP bilgilerinizi girip kaydedin.');
  }

  const transporter = createTransporter(settings);
  const fromEmail = sanitizeHeaderValue(settings.from_email || settings.smtp_user);
  const replyTo = sanitizeHeaderValue(settings.reply_to || fromEmail);

  try {
    const info = await transporter.sendMail({
      from: buildFromAddress(settings),
      to: cleanTo,
      replyTo,
      subject,
      text: plain,
      html,
    });

    return {
      ok: true,
      messageId: info.messageId,
      message: `Test e-postası ${cleanTo} adresine başarıyla gönderildi.`,
    };
  } finally {
    transporter.close();
  }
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
      sender_name: campaign.company_name || settings.from_name || settings.smtp_user,
      website: lead.website || '',
    };

    const renderedSubject = sanitizeHeaderValue(renderTemplate(campaign.subject, vars));
    const renderedBody = renderTemplate(campaign.body_text, vars);
    const { plain, html } = buildEmailBodies(renderedBody, settings);

    let transporter = null;
    let smtpDelivered = false;
    let sentMessageId = '';
    try {
      if (!settings.smtp_host || !settings.smtp_user || !settings.smtp_pass) {
        throw new Error('Gönderim için önce Ayarlar → SMTP sekmesinden e-posta hesabını bağla.');
      }

      transporter = createTransporter(settings);
      const fromEmail = sanitizeHeaderValue(settings.from_email || settings.smtp_user);
      const replyTo = sanitizeHeaderValue(settings.reply_to || fromEmail);

      const info = await transporter.sendMail({
        from: buildFromAddress(settings),
        to: recipientEmail,
        replyTo,
        subject: renderedSubject,
        text: plain,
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
    } finally {
      transporter?.close();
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
