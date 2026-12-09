import nodemailer from 'nodemailer';
import { dbGet, dbRun, getSettings, hasEverBeenSent, isEmailSuppressed } from './db.mjs';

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
  let out = String(template || '');
  const replacements = {
    firma_adi: vars.company_name || 'Değerli İş Ortağımız',
    sehir: vars.city || 'bölgeniz',
    sektor: vars.sector || 'sektörünüz',
    gonderen_adi: vars.sender_name || 'Ekibimiz',
    website: vars.website || '',
    tarih: new Date().toLocaleDateString('tr-TR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    }),
  };

  for (const [key, val] of Object.entries(replacements)) {
    const regex = new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, 'gi');
    out = out.replace(regex, val);
  }
  return out;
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
  return nodemailer.createTransport({
    host: cfg.smtp_host,
    port: Number(cfg.smtp_port) || 587,
    secure: Boolean(cfg.smtp_secure),
    auth: {
      user: cfg.smtp_user,
      pass: cfg.smtp_pass,
    },
    connectionTimeout: 12000,
    greetingTimeout: 10000,
  });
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
  await transporter.verify();
  return { ok: true, message: `${settings.smtp_host}:${settings.smtp_port} bağlantısı doğrulandı.` };
}

export async function sendTestEmail({ toEmail, campaignId = null }) {
  const settings = await getSettings();
  if (!toEmail || !toEmail.includes('@')) {
    throw new Error('Geçerli bir test e-posta adresi girin.');
  }

  let subject = 'RotaMail SMTP Test E-postası';
  let body =
    'Bu e-posta, RotaMail otomasyon panelinizin SMTP gönderim ayarlarını doğrulamak için gönderildi.\n\nBağlantınız sorunsuz çalışıyor.';

  if (campaignId) {
    const camp = await dbGet('SELECT * FROM campaigns WHERE id = ?', campaignId);
    if (camp) {
      const vars = {
        company_name: 'Örnek Lojistik A.Ş.',
        city: 'İstanbul',
        sector: camp.sector,
        sender_name: camp.company_name || settings.from_name,
        website: 'https://orneklojistik.com.tr',
      };
      subject = `[TEST] ${renderTemplate(camp.subject, vars)}`;
      body = renderTemplate(camp.body_text, vars);
    }
  }

  const { plain, html } = buildEmailBodies(body, settings);

  if (!settings.smtp_host || !settings.smtp_user || !settings.smtp_pass) {
    throw new Error('Gerçek test maili göndermek için önce SMTP bilgilerinizi girip kaydedin.');
  }

  const transporter = createTransporter(settings);
  const fromEmail = settings.from_email || settings.smtp_user;
  const fromHeader = settings.from_name ? `"${settings.from_name}" <${fromEmail}>` : fromEmail;

  const info = await transporter.sendMail({
    from: fromHeader,
    to: toEmail.trim(),
    replyTo: settings.reply_to || fromEmail,
    subject,
    text: plain,
    html,
  });

  return {
    ok: true,
    messageId: info.messageId,
    message: `Test e-postası ${toEmail} adresine başarıyla gönderildi.`,
  };
}

export async function dispatchEmailToLead({ campaign, lead, forceMode = null }) {
  const settings = await getSettings();
  const now = new Date().toISOString();
  const recipientEmail = String(lead.email || '').trim().toLowerCase();

  if (await isEmailSuppressed(recipientEmail)) {
    await dbRun(`UPDATE leads SET status = 'unsubscribed' WHERE id = ?`, lead.id);
    await dbRun(
      `INSERT INTO dispatch_logs (
        campaign_id, campaign_name, lead_id, company_name, recipient_email,
        subject, body_preview, status, mode, error_message, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'skipped', ?, ?, ?)`,
      campaign.id,
      campaign.name,
      lead.id,
      lead.company_name,
      recipientEmail,
      campaign.subject,
      'Kara listede / abonelikten çıkmış olduğu için atlandı.',
      settings.dry_run ? 'dry_run' : 'live',
      'Kara listede',
      now
    );
    return { status: 'skipped', reason: 'Kara listede' };
  }

  if (campaign.single_send_only && (await hasEverBeenSent(recipientEmail, campaign.id))) {
    await dbRun(
      `UPDATE leads SET status = 'skipped', error_message = ? WHERE id = ?`,
      'Tek seferlik kuralı: Daha önce gönderildi',
      lead.id
    );
    return { status: 'skipped', reason: 'Daha önce gönderildi (tek seferlik kuralı)' };
  }

  const vars = {
    company_name: lead.company_name,
    city: lead.city || (campaign.cities || '').split(',')[0]?.trim() || '',
    sector: lead.sector || campaign.sector,
    sender_name: campaign.company_name || settings.from_name,
    website: lead.website || '',
  };

  const renderedSubject = renderTemplate(campaign.subject, vars);
  const renderedBody = renderTemplate(campaign.body_text, vars);
  const { plain, html } = buildEmailBodies(renderedBody, settings);

  const isDryRun = forceMode ? forceMode === 'dry_run' : Boolean(settings.dry_run);

  if (isDryRun) {
    const fakeId = `<sim-${Date.now()}-${lead.id}@rotamail.local>`;
    await dbRun(
      `UPDATE leads SET status = 'sent', sent_at = ?, error_message = NULL WHERE id = ?`,
      now,
      lead.id
    );
    await dbRun(
      `UPDATE campaigns SET last_sent_at = ?, updated_at = ? WHERE id = ?`,
      now,
      now,
      campaign.id
    );
    await dbRun(
      `INSERT INTO dispatch_logs (
        campaign_id, campaign_name, lead_id, company_name, recipient_email,
        subject, body_preview, status, mode, message_id, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'simulated', 'dry_run', ?, ?)`,
      campaign.id,
      campaign.name,
      lead.id,
      lead.company_name,
      recipientEmail,
      renderedSubject,
      plain.slice(0, 1200),
      fakeId,
      now
    );
    return { status: 'simulated', mode: 'dry_run', messageId: fakeId };
  }

  try {
    if (!settings.smtp_host || !settings.smtp_user || !settings.smtp_pass) {
      throw new Error('Canlı gönderim için SMTP ayarları eksik. Ayarlar sekmesinden doldurun.');
    }

    const transporter = createTransporter(settings);
    const fromEmail = settings.from_email || settings.smtp_user;
    const fromHeader = settings.from_name
      ? `"${settings.from_name}" <${fromEmail}>`
      : fromEmail;

    const info = await transporter.sendMail({
      from: fromHeader,
      to: recipientEmail,
      replyTo: settings.reply_to || fromEmail,
      subject: renderedSubject,
      text: plain,
      html,
      headers: {
        'X-Auto-Response-Suppress': 'OOF, AutoReply',
      },
    });

    await dbRun(
      `UPDATE leads SET status = 'sent', sent_at = ?, error_message = NULL WHERE id = ?`,
      now,
      lead.id
    );
    await dbRun(
      `UPDATE campaigns SET last_sent_at = ?, updated_at = ? WHERE id = ?`,
      now,
      now,
      campaign.id
    );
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
      info.messageId || '',
      now
    );

    return { status: 'sent', mode: 'live', messageId: info.messageId };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await dbRun(
      `UPDATE leads SET status = 'failed', error_message = ? WHERE id = ?`,
      errMsg,
      lead.id
    );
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
    );
    return { status: 'failed', mode: 'live', error: errMsg };
  }
}
