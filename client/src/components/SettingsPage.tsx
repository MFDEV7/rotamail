import { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  Download,
  KeyRound,
  Loader2,
  LogOut,
  MailCheck,
  Radio,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  api,
  downloadAuthenticatedFile,
  type AppSettings,
  type AuthUser,
  type Campaign,
  type KeepAliveOverview,
  type SecurityLog,
  formatDateTimeTR,
} from '@/lib/api';

interface SettingsPageProps {
  campaigns: Campaign[];
  user: AuthUser | null;
  onRefresh: () => void;
  onLogout: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

type SettingsSection = 'smtp' | 'server' | 'security' | 'suppression';

const EVENT_LABELS: Record<string, { label: string; cls: string }> = {
  owner_created: { label: 'Hesap Oluşturuldu', cls: 'bg-success-soft text-success' },
  login_success: { label: 'Başarılı Giriş', cls: 'bg-success-soft text-success' },
  login_failed: { label: 'Hatalı Giriş', cls: 'bg-danger-soft text-danger' },
  login_blocked: { label: 'Kilitlendi', cls: 'bg-danger-soft text-danger' },
  password_changed: { label: 'Şifre Değişti', cls: 'bg-warning-soft text-warning' },
  password_change_failed: { label: 'Hatalı Şifre Değişimi', cls: 'bg-danger-soft text-danger' },
  sessions_revoked: { label: 'Oturumlar Kapatıldı', cls: 'bg-warning-soft text-warning' },
  token_reuse_detected: { label: 'Token Tekrarı', cls: 'bg-danger-soft text-danger' },
};

const QUICK_PING_PRESETS = [
  { minutes: 10, label: '10 dk' },
  { minutes: 30, label: '30 dk' },
  { minutes: 360, label: '6 saat' },
  { minutes: 720, label: '12 saat' },
  { minutes: 1440, label: '24 saat' },
];

export function SettingsPage({
  campaigns,
  user,
  onRefresh,
  onLogout,
  onToast,
}: SettingsPageProps) {
  const [section, setSection] = useState<SettingsSection>('smtp');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [presets, setPresets] = useState<
    Record<
      string,
      { label: string; host: string; port: number; secure: boolean; transport?: 'https_api' | 'smtp' }
    >
  >({});
  const [suppression, setSuppression] = useState<
    Array<{ email: string; reason: string; created_at: string }>
  >([]);
  const [securityLogs, setSecurityLogs] = useState<SecurityLog[]>([]);
  const [keepAlive, setKeepAlive] = useState<KeepAliveOverview | null>(null);
  const [pingForm, setPingForm] = useState({
    keepalive_enabled: true,
    keepalive_url: '',
    keepalive_interval_minutes: 10,
    keepalive_run_scheduler: true,
  });

  const [saving, setSaving] = useState(false);
  const [savingPing, setSavingPing] = useState(false);
  const [pingingNow, setPingingNow] = useState(false);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [testRecipient, setTestRecipient] = useState('');
  const [showGmailGuide, setShowGmailGuide] = useState(false);
  const [newSuppressEmail, setNewSuppressEmail] = useState('');
  const [loadError, setLoadError] = useState('');

  // Change password state
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [changingPw, setChangingPw] = useState(false);

  const loadAll = async () => {
    setLoadError('');
    const [res, sup, sec, ka] = await Promise.all([
      api.getSettings(),
      api.getSuppression(),
      api.getSecurityLogs(),
      api.getKeepAliveStatus(),
    ]);
    setSettings(res.settings);
    setPresets(res.presets || {});
    setSuppression(Array.isArray(sup) ? sup : []);
    setSecurityLogs(Array.isArray(sec) ? sec : []);
    setKeepAlive(ka);
    if (ka?.config) setPingForm(ka.config);
    if (!testRecipient && (res.settings?.from_email || res.settings?.smtp_user || user?.email)) {
      setTestRecipient(res.settings.from_email || res.settings.smtp_user || user?.email || '');
    }
  };

  useEffect(() => {
    loadAll().catch((err) => {
      setLoadError(err instanceof Error ? err.message : 'Ayarlar yüklenemedi.');
    });
  }, []);

  const isHttpsApiProvider = (provider?: string) =>
    provider === 'brevo_api' || provider === 'resend_api';

  const handlePresetChange = (provider: string) => {
    if (!settings) return;
    const p = presets[provider];
    if (!p) return;
    const nextIsApi = isHttpsApiProvider(provider);
    const inferredFrom =
      nextIsApi && !settings.from_email && settings.smtp_user.includes('@')
        ? settings.smtp_user
        : settings.from_email;
    setSettings({
      ...settings,
      smtp_provider: provider,
      smtp_host: p.host || (nextIsApi ? '' : settings.smtp_host),
      smtp_port: p.port,
      smtp_secure: p.secure,
      from_email: inferredFrom,
      smtp_pass: '',
    });
  };

  // Only send explicit SMTP & delivery fields so saving SMTP NEVER overwrites Keep-Alive or scheduler_enabled!
  const buildSmtpPayload = (s: AppSettings): Partial<AppSettings> => ({
    smtp_provider: s.smtp_provider,
    smtp_host: s.smtp_host,
    smtp_port: s.smtp_port,
    smtp_secure: s.smtp_secure,
    smtp_user: s.smtp_user,
    smtp_pass: s.smtp_pass,
    from_name: s.from_name,
    from_email: s.from_email,
    reply_to: s.reply_to,
    global_daily_limit: s.global_daily_limit,
    include_unsubscribe_footer: s.include_unsubscribe_footer,
    unsubscribe_text: s.unsubscribe_text,
  });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const res = await api.saveSettings(buildSmtpPayload(settings));
      setSettings(res.settings);
      onToast(
        isHttpsApiProvider(res.settings.smtp_provider)
          ? 'HTTPS E-posta API ayarları AES-256-GCM ile şifrelenerek kaydedildi.'
          : 'SMTP ayarları AES-256-GCM ile şifrelenerek kaydedildi.'
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Kaydedilemedi', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveKeepAlive = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPing(true);
    try {
      const updated = await api.saveKeepAliveConfig({
        keepalive_enabled: pingForm.keepalive_enabled,
        keepalive_url: pingForm.keepalive_url,
        keepalive_interval_minutes: Math.max(
          1,
          Math.min(1440, Number(pingForm.keepalive_interval_minutes) || 10)
        ),
        keepalive_run_scheduler: pingForm.keepalive_run_scheduler,
      });
      setKeepAlive(updated);
      setPingForm(updated.config);
      const mins = updated.config.keepalive_interval_minutes;
      const readable = mins >= 60 && mins % 60 === 0 ? `${mins / 60} saatte bir` : `${mins} dakikada bir`;
      onToast(
        updated.config.keepalive_enabled
          ? `Keep-Alive ping ${readable} çalışacak şekilde kaydedildi.`
          : 'Otomatik Keep-Alive ping durduruldu.'
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ping ayarları kaydedilemedi', 'err');
    } finally {
      setSavingPing(false);
    }
  };

  const handlePingNow = async () => {
    setPingingNow(true);
    try {
      const res = await api.triggerManualPing();
      setKeepAlive(res.overview);
      if (res.result.ok) {
        onToast(`Ping başarılı: HTTP ${res.result.statusCode} (${res.result.latencyMs} ms)`);
      } else {
        onToast(`Ping hatası: ${res.result.error || `HTTP ${res.result.statusCode}`}`, 'err');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ping gönderilemedi', 'err');
    } finally {
      setPingingNow(false);
    }
  };

  const handleTestConnection = async () => {
    if (!settings) return;
    setTestingSmtp(true);
    try {
      const payload = buildSmtpPayload(settings);
      const saved = await api.saveSettings(payload);
      setSettings(saved.settings);
      onRefresh();
      const res = await api.testSmtp(payload);
      onToast(res.message);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'SMTP bağlantısı başarısız', 'err');
    } finally {
      setTestingSmtp(false);
    }
  };

  const handleSendTest = async () => {
    if (!settings) return;
    setSendingTest(true);
    try {
      const saved = await api.saveSettings(buildSmtpPayload(settings));
      setSettings(saved.settings);
      onRefresh();
      const res = await api.sendTestEmail(testRecipient, campaigns[0]?.id || null);
      onToast(res.message);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test maili gönderilemedi', 'err');
    } finally {
      setSendingTest(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangingPw(true);
    try {
      const res = await api.changePassword(currentPw, newPw);
      setCurrentPw('');
      setNewPw('');
      onToast(res.message);
      api
        .getSecurityLogs()
        .then((sec) => setSecurityLogs(Array.isArray(sec) ? sec : []))
        .catch(() => {});
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Şifre değiştirilemedi', 'err');
    } finally {
      setChangingPw(false);
    }
  };

  const handleRevokeAll = async () => {
    if (
      !window.confirm(
        'Tüm cihazlardaki aktif oturumlar kapatılsın mı? Tekrar giriş yapman gerekecek.'
      )
    ) {
      return;
    }
    try {
      await api.revokeAllSessions();
      onLogout();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Oturumlar kapatılamadı', 'err');
    }
  };

  const handleAddSuppression = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSuppressEmail.trim()) return;
    try {
      await api.addSuppression(newSuppressEmail.trim(), 'Manuel eklendi');
      setNewSuppressEmail('');
      onToast('E-posta kara listeye eklendi.');
      api
        .getSuppression()
        .then((sup) => setSuppression(Array.isArray(sup) ? sup : []))
        .catch(() => {});
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Eklenemedi', 'err');
    }
  };

  const copyText = (text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      onToast('Adres panoya kopyalandı.');
    });
  };

  if (!settings) {
    if (loadError) {
      return (
        <div className="ledger-card p-6 space-y-3 border-l-4 border-l-danger">
          <div className="font-semibold text-ink">Ayarlar yüklenemedi</div>
          <div className="text-[13px] text-muted">{loadError}</div>
          <button
            type="button"
            onClick={() =>
              loadAll().catch((err) =>
                setLoadError(err instanceof Error ? err.message : 'Ayarlar yüklenemedi.')
              )
            }
            className="btn-primary text-[13px]"
          >
            Tekrar Dene
          </button>
        </div>
      );
    }
    return <div className="h-64 ledger-card animate-pulse" />;
  }

  const externalBase =
    keepAlive?.environment.renderExternalUrl ||
    (typeof window !== 'undefined' ? window.location.origin : 'https://uygulaman.onrender.com');
  const externalPingUrl = `${externalBase.replace(/\/+$/, '')}/api/ping?source=external`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="kicker mb-1">05 / Gönderim, Keep-Alive Ping ve Güvenlik</div>
          <h1 className="text-2xl sm:text-[32px] font-bold tracking-tight leading-tight">
            Ayarlar ve Sunucu
          </h1>
        </div>

        {/* Segmented Sub-Navigation */}
        <div className="inline-flex rounded-[8px] border border-border p-1 bg-surface-subtle text-[13px] overflow-x-auto max-w-full">
          {[
            ['smtp', 'SMTP'],
            ['server', 'Sunucu & Ping'],
            ['security', 'Hesap & JWT'],
            ['suppression', `Kara Liste (${suppression.length})`],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id as SettingsSection)}
              className={`px-3 py-1.5 rounded-[6px] font-medium transition-colors whitespace-nowrap ${
                section === id ? 'bg-surface text-ink shadow-xs' : 'text-muted hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* SECTION 1: E-POSTA GÖNDERİMİ (HTTPS API & SMTP) */}
      {section === 'smtp' && (() => {
        const isApiMode = isHttpsApiProvider(settings.smtp_provider);
        const isBrevo = settings.smtp_provider === 'brevo_api';
        return (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <form onSubmit={handleSave} className="xl:col-span-7 ledger-card p-5 sm:p-6 space-y-5">
              <div className="flex items-center justify-between border-b border-border pb-3 gap-2">
                <div>
                  <h2 className="text-lg font-bold">
                    {isApiMode ? 'HTTPS E-posta API Hesabı (Port 443)' : 'SMTP E-posta Hesabı'}
                  </h2>
                  <p className="text-[13px] text-muted mt-0.5">
                    {isApiMode
                      ? 'API anahtarın AES-256-GCM ile şifrelenir; Render ücretsiz planda sıfır timeout ile çalışır.'
                      : 'Şifren veritabanında AES-256-GCM ile şifrelenir ve tarayıcıya geri gönderilmez.'}
                  </p>
                </div>
                {settings.smtp_pass_configured && (
                  <span className="font-mono text-[10.5px] px-2 py-0.5 rounded-full bg-success-soft text-success shrink-0">
                    {isApiMode ? 'ANAHTAR KAYITLI' : 'ŞİFRE KAYITLI'}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {Object.entries(presets).map(([key]) => {
                  const isRenderApi = key === 'brevo_api' || key === 'resend_api';
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handlePresetChange(key)}
                      className={`px-3 py-2 rounded-[7px] border text-[12.5px] font-medium text-left transition-colors ${
                        settings.smtp_provider === key
                          ? 'border-accent bg-accent-soft text-accent font-semibold'
                          : 'border-border bg-surface hover:bg-surface-subtle text-ink'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span>
                          {key === 'brevo_api'
                            ? 'Brevo API'
                            : key === 'resend_api'
                            ? 'Resend API'
                            : key === 'gmail'
                            ? 'Gmail SMTP'
                            : key === 'yandex'
                            ? 'Yandex SMTP'
                            : key === 'outlook'
                            ? 'Outlook / 365'
                            : 'Özel SMTP'}
                        </span>
                        {isRenderApi && (
                          <span className="font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-success-soft text-success shrink-0">
                            443
                          </span>
                        )}
                      </div>
                      {key === 'brevo_api' && (
                        <div className="text-[11px] text-muted font-normal mt-0.5">
                          300/gün ücretsiz · Render
                        </div>
                      )}
                      {key === 'resend_api' && (
                        <div className="text-[11px] text-muted font-normal mt-0.5">
                          100/gün ücretsiz · Render
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {isApiMode ? (
                <>
                  <div className="rounded-[8px] border border-border bg-surface-subtle p-3.5 text-[12.5px] text-muted space-y-1.5">
                    <div className="font-semibold text-ink">
                      {isBrevo
                        ? 'Brevo Ücretsiz API Kurulumu (Kredi Kartsız · 300 Mail/Gün)'
                        : 'Resend Ücretsiz API Kurulumu (Kredi Kartsız · 100 Mail/Gün)'}
                    </div>
                    {isBrevo ? (
                      <ol className="list-decimal list-inside space-y-1">
                        <li>
                          <strong className="text-ink">app.brevo.com</strong> adresinde ücretsiz hesap
                          aç ve <strong className="text-ink">Senders &amp; IP → Senders</strong>{' '}
                          bölümünden kurumsal adresini (ör. <code className="font-mono">info@sirketin.com</code>) doğrulama linkiyle onayla.
                        </li>
                        <li>
                          Sağ üst menüden <strong className="text-ink">SMTP &amp; API → API Keys</strong>{' '}
                          sekmesine girip <strong className="text-ink">Generate a new API key</strong> de.
                        </li>
                        <li>
                          <code className="font-mono text-ink">xkeysib-...</code> ile başlayan anahtarı
                          aşağıya yapıştırıp <strong className="text-ink">Bağlantıyı Doğrula</strong>&apos;ya bas.
                        </li>
                      </ol>
                    ) : (
                      <ol className="list-decimal list-inside space-y-1">
                        <li>
                          <strong className="text-ink">resend.com</strong> hesabında{' '}
                          <strong className="text-ink">Domains</strong> kısmından alan adını doğrula.
                        </li>
                        <li>
                          <strong className="text-ink">API Keys → Create API Key</strong> ile{' '}
                          <code className="font-mono text-ink">re_...</code> anahtarını oluştur.
                        </li>
                        <li>
                          Anahtarı ve doğruladığın gönderen e-posta adresini aşağıya girip{' '}
                          <strong className="text-ink">Bağlantıyı Doğrula</strong>&apos;ya bas.
                        </li>
                      </ol>
                    )}
                  </div>

                  <div>
                    <label className="block kicker mb-1">
                      {isBrevo ? 'Brevo API Anahtarı (xkeysib-...)' : 'Resend API Anahtarı (re_...)'}
                    </label>
                    <input
                      type="password"
                      value={settings.smtp_pass}
                      onChange={(e) => setSettings({ ...settings, smtp_pass: e.target.value })}
                      placeholder={
                        settings.smtp_pass_configured
                          ? '•••••••• (değiştirmek için yeni API anahtarını yapıştır)'
                          : isBrevo
                          ? 'xkeysib-xxxxxxxxxxxxxxxx...'
                          : 're_xxxxxxxxxxxxxxxx...'
                      }
                      className="field-input font-mono text-[13px]"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="rounded-[8px] border border-warning/35 bg-warning-soft px-3.5 py-2.5 text-[12.5px] text-ink">
                    <strong className="text-warning">Render Ücretsiz Plan Notu:</strong> Render Free
                    dış SMTP portlarını (<code className="font-mono">465/587</code>) engeller. Render
                    üzerinden kesintisiz gönderim için yukarıdan{' '}
                    <strong>Brevo API</strong> veya <strong>Resend API</strong> (Port 443) seçin;
                    klasik SMTP yerel PC veya VPS kurulumlarında çalışır.
                  </div>

                  {settings.smtp_provider === 'gmail' && (
                    <div className="rounded-[8px] border border-border bg-surface-subtle overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowGmailGuide(!showGmailGuide)}
                        className="w-full px-4 py-2.5 flex items-center justify-between text-[13px] font-semibold"
                      >
                        <span>Gmail Ücretsiz Uygulama Şifresi Nasıl Alınır?</span>
                        {showGmailGuide ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                      </button>
                      {showGmailGuide && (
                        <ol className="px-4 pb-3.5 text-[12.5px] text-muted space-y-1.5 list-decimal list-inside border-t border-border pt-2.5">
                          <li>
                            Google hesabında <strong className="text-ink">2 Adımlı Doğrulama</strong>
                            &apos;yı aç (myaccount.google.com/security).
                          </li>
                          <li>
                            Arama çubuğuna <strong className="text-ink">Uygulama Şifreleri</strong> yaz
                            ve &quot;RotaMail&quot; adıyla yeni şifre üret.
                          </li>
                          <li>
                            Üretilen 16 haneli kodu aşağıdaki şifre alanına yapıştır (günlük güvenli
                            ücretsiz sınır: 40–80 mail).
                          </li>
                        </ol>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5">
                    <div className="sm:col-span-6">
                      <label className="block kicker mb-1">SMTP Sunucusu</label>
                      <input
                        value={settings.smtp_host}
                        onChange={(e) => setSettings({ ...settings, smtp_host: e.target.value })}
                        placeholder="smtp.gmail.com"
                        className="field-input font-mono text-[13px]"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block kicker mb-1">Port</label>
                      <input
                        type="number"
                        value={settings.smtp_port}
                        onChange={(e) => setSettings({ ...settings, smtp_port: Number(e.target.value) })}
                        className="field-input font-mono tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-3 flex items-end">
                      <label className="flex items-center gap-2 h-[38px] text-[13px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={settings.smtp_secure}
                          onChange={(e) => setSettings({ ...settings, smtp_secure: e.target.checked })}
                          className="accent-[var(--accent)]"
                        />
                        SSL (465)
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block kicker mb-1">E-posta / Kullanıcı Adı</label>
                      <input
                        value={settings.smtp_user}
                        onChange={(e) => setSettings({ ...settings, smtp_user: e.target.value })}
                        placeholder="operasyon@sirketin.com"
                        className="field-input font-mono text-[13px]"
                      />
                    </div>
                    <div>
                      <label className="block kicker mb-1">Uygulama Şifresi / SMTP Şifresi</label>
                      <input
                        type="password"
                        value={settings.smtp_pass}
                        onChange={(e) => setSettings({ ...settings, smtp_pass: e.target.value })}
                        placeholder={
                          settings.smtp_pass_configured
                            ? '•••••••• (değiştirmek için yaz)'
                            : 'xxxx xxxx xxxx xxxx'
                        }
                        className="field-input font-mono text-[13px]"
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-2 border-t border-border">
                <div>
                  <label className="block kicker mb-1">Gönderen Adı</label>
                  <input
                    value={settings.from_name}
                    onChange={(e) => setSettings({ ...settings, from_name: e.target.value })}
                    placeholder="Örn: Mavna Logistics"
                    className="field-input"
                  />
                </div>
                <div>
                  <label className="block kicker mb-1">
                    {isApiMode ? 'Gönderen Adres *' : 'Gönderen Adres'}
                  </label>
                  <input
                    type="email"
                    required={isApiMode}
                    value={settings.from_email}
                    onChange={(e) => setSettings({ ...settings, from_email: e.target.value })}
                    placeholder={isApiMode ? 'info@sirketin.com' : 'Boşsa SMTP adresi'}
                    className="field-input font-mono text-[13px]"
                  />
                </div>
                <div>
                  <label className="block kicker mb-1">Günlük Kota</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={settings.global_daily_limit}
                    onChange={(e) =>
                      setSettings({ ...settings, global_daily_limit: Number(e.target.value) })
                    }
                    className="field-input font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-border">
                <label className="flex items-center gap-2 text-[13px] font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.include_unsubscribe_footer}
                    onChange={(e) =>
                      setSettings({ ...settings, include_unsubscribe_footer: e.target.checked })
                    }
                    className="accent-[var(--accent)]"
                  />
                  Alt bilgiye abonelikten çıkma (opt-out) notu ekle
                </label>
                <textarea
                  rows={2}
                  value={settings.unsubscribe_text}
                  onChange={(e) => setSettings({ ...settings, unsubscribe_text: e.target.value })}
                  className="field-input text-[12.5px]"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  disabled={testingSmtp}
                  onClick={handleTestConnection}
                  className="btn-secondary"
                >
                  {testingSmtp ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <CheckCircle2 size={14} />
                  )}
                  Bağlantıyı Doğrula
                </button>
                <button type="submit" disabled={saving} className="btn-primary">
                  <Save size={15} />
                  Ayarları Kaydet
                </button>
              </div>
            </form>

            <div className="xl:col-span-5 space-y-5">
              <div className="ledger-card p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="kicker">Kutu Kontrolü</div>
                    <h3 className="text-base font-bold mt-0.5">Kendine Test Maili Gönder</h3>
                  </div>
                  <MailCheck size={18} className="text-muted" />
                </div>
                <p className="text-[13px] text-muted">
                  Gerçek alıcılara geçmeden önce kendi gelen kutuna 1 test maili atıp teslimatı gör.
                </p>
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={testRecipient}
                    onChange={(e) => setTestRecipient(e.target.value)}
                    placeholder="seninmailin@gmail.com"
                    className="field-input font-mono text-[13px]"
                  />
                  <button
                    type="button"
                    disabled={sendingTest || !testRecipient}
                    onClick={handleSendTest}
                    className="btn-primary shrink-0"
                  >
                    {sendingTest ? <Loader2 size={14} className="animate-spin" /> : 'Test At'}
                  </button>
                </div>
              </div>

              <div className="ledger-card p-5 space-y-3">
                <div className="kicker">Veri Yedekleme</div>
                <h3 className="text-base font-bold">Tam Sistem Yedeği (JSON)</h3>
                <p className="text-[13px] text-muted">
                  Tüm kampanyalarını, bulduğun firmaları, takvim planlarını ve gönderim raporlarını
                  (şifreler hariç) tek dosyada indir.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    downloadAuthenticatedFile('/api/backup/export', 'rotamail-yedek.json').catch(
                      (err) =>
                        onToast(err instanceof Error ? err.message : 'Yedek indirilemedi', 'err')
                    )
                  }
                  className="btn-secondary w-full"
                >
                  <Download size={14} />
                  JSON Yedeği İndir
                </button>
              </div>
            </div>
        </div>
        );
      })()}

      {/* SECTION 2: RENDER + TURSO + CONFIGURABLE KEEP-ALIVE PING */}
      {section === 'server' && keepAlive && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left: Configurable Keep-Alive Ping Form */}
          <form
            onSubmit={handleSaveKeepAlive}
            className="xl:col-span-7 ledger-card p-5 sm:p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3 border-b border-border pb-4">
              <div>
                <div className="kicker mb-0.5">Render 15 Dk Uyku Koruması</div>
                <h2 className="text-lg font-bold">Otomatik Keep-Alive Ping Motoru</h2>
                <p className="text-[13px] text-muted mt-0.5">
                  Render sunucusunun 15 dakikada bir uykuya geçmesini engellemek için belirlediğin
                  dakika aralığında otomatik ping atar. Süreyi istediğin zaman buradan
                  değiştirebilirsin.
                </p>
              </div>
              <span
                className={`font-mono text-[11px] px-2.5 py-1 rounded-full shrink-0 inline-flex items-center gap-1.5 ${
                  keepAlive.runtime.active
                    ? 'bg-success-soft text-success'
                    : 'bg-surface-subtle text-muted'
                }`}
              >
                <Radio size={12} />
                {keepAlive.runtime.active ? `AKTİF (${keepAlive.runtime.intervalMinutes} DK)` : 'KAPALI'}
              </span>
            </div>

            {/* Enable Switch */}
            <label className="flex items-center justify-between p-3.5 rounded-[8px] bg-surface-subtle border border-border cursor-pointer">
              <div>
                <div className="text-[14px] font-semibold">Otomatik Ping Gönderimi</div>
                <div className="text-[12.5px] text-muted">
                  Açık olduğunda sunucu kendi dış adresine düzenli aralıklarla ping atar.
                </div>
              </div>
              <input
                type="checkbox"
                checked={pingForm.keepalive_enabled}
                onChange={(e) =>
                  setPingForm({ ...pingForm, keepalive_enabled: e.target.checked })
                }
                className="w-5 h-5 accent-[var(--accent)]"
              />
            </label>

            {/* Ping Interval Selector + Quick Presets */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="kicker">Ping Süresi (Dakika · 1–1440)</label>
                <span className="font-mono text-[11.5px] text-muted">
                  7/24: 10 dk · Tasarruf: 12–24 saat
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={pingForm.keepalive_interval_minutes}
                  onChange={(e) =>
                    setPingForm({
                      ...pingForm,
                      keepalive_interval_minutes: Number(e.target.value),
                    })
                  }
                  className="field-input font-mono tabular-nums w-28"
                />
                <span className="text-[13px] text-muted mr-2">dakikada bir</span>

                <div className="flex flex-wrap items-center gap-1.5">
                  {QUICK_PING_PRESETS.map((p) => (
                    <button
                      key={p.minutes}
                      type="button"
                      onClick={() =>
                        setPingForm({ ...pingForm, keepalive_interval_minutes: p.minutes })
                      }
                      className={`px-2.5 py-1.5 rounded-[6px] font-mono text-[12px] border transition-colors ${
                        pingForm.keepalive_interval_minutes === p.minutes
                          ? 'border-accent bg-accent-soft text-accent font-semibold'
                          : 'border-border bg-surface hover:bg-surface-subtle text-muted'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {pingForm.keepalive_interval_minutes > 14 && (
                <div className="text-[12px] text-muted p-2.5 rounded-[7px] bg-surface-subtle border border-border">
                  Render 15 dakikada uyuduğu için 15 dk üzeri aralıklarda (ör. 12 saatte 1) sunucuyu
                  dışarıdan uyandırmak gerekir; sağdaki adresi ücretsiz{' '}
                  <strong className="text-ink">cron-job.org</strong>&apos;da 12 saatte bir çağıracak
                  şekilde eklediğinde sunucu günde sadece birkaç dakika çalışır ve kotanı korur.
                </div>
              )}
            </div>

            {/* Target URL */}
            <div>
              <label className="block kicker mb-1">Hedef Ping Adresi (URL)</label>
              <input
                type="url"
                value={pingForm.keepalive_url}
                onChange={(e) => setPingForm({ ...pingForm, keepalive_url: e.target.value })}
                placeholder="Boş bırakırsan Render'da otomatik algılanır (https://uygulaman.onrender.com/api/ping)"
                className="field-input font-mono text-[13px]"
              />
              <div className="text-[11.5px] font-mono text-muted mt-1">
                Şu an kullanılan adres: {keepAlive.runtime.effectiveUrl}
              </div>
            </div>

            {/* Also tick scheduler */}
            <label className="flex items-start gap-2.5 text-[13px] cursor-pointer">
              <input
                type="checkbox"
                checked={pingForm.keepalive_run_scheduler}
                onChange={(e) =>
                  setPingForm({ ...pingForm, keepalive_run_scheduler: e.target.checked })
                }
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span>
                Her ping sırasında zamanı gelmiş takvim ve aralıklı e-postaları da kontrol et
              </span>
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
              <button
                type="button"
                disabled={pingingNow}
                onClick={handlePingNow}
                className="btn-secondary"
              >
                {pingingNow ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Activity size={14} />
                )}
                Şimdi Manuel Ping At
              </button>
              <button type="submit" disabled={savingPing} className="btn-primary">
                <Save size={15} />
                Ping Ayarlarını Kaydet
              </button>
            </div>
          </form>

          {/* Right: DB Status + External Backup Wake-up + Ping Logs */}
          <div className="xl:col-span-5 space-y-5">
            {/* Turso / Render Status */}
            <div className="ledger-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="kicker">Veritabanı Altyapısı</div>
                  <h3 className="text-base font-bold mt-0.5">
                    {keepAlive.environment.isTurso
                      ? 'Turso Bulut SQLite (Kalıcı)'
                      : 'Yerel SQLite (Bu Bilgisayar)'}
                  </h3>
                </div>
                <Database
                  size={18}
                  className={keepAlive.environment.isTurso ? 'text-success' : 'text-muted'}
                />
              </div>

              <p className="text-[12.5px] text-muted leading-relaxed">
                {keepAlive.environment.isTurso
                  ? 'Render yeniden başlasa bile tüm kampanyaların, bulduğun firmalar ve raporların Turso bulutunda güvenle saklanır.'
                  : 'Render üzerinde kalıcı veri için Render ortam değişkenlerine TURSO_DATABASE_URL ve TURSO_AUTH_TOKEN eklemen yeterli; sistem otomatik Turso moduna geçer.'}
              </p>

              <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[11.5px]">
                <div className="p-2.5 rounded-[7px] bg-surface-subtle border border-border">
                  <div className="text-muted text-[10px]">SON PİNG</div>
                  <div className="text-ink mt-0.5">
                    {keepAlive.runtime.lastPingAt
                      ? `${keepAlive.runtime.lastStatusCode || 0} · ${keepAlive.runtime.lastLatencyMs} ms`
                      : 'Henüz atılmadı'}
                  </div>
                </div>
                <div className="p-2.5 rounded-[7px] bg-surface-subtle border border-border">
                  <div className="text-muted text-[10px]">SONRAKİ PİNG</div>
                  <div className="text-ink mt-0.5 truncate">
                    {formatDateTimeTR(keepAlive.runtime.nextPingAt)}
                  </div>
                </div>
              </div>
            </div>

            {/* Backup External Wake-up URL */}
            <div className="ledger-card p-5 space-y-2.5">
              <div className="kicker">Yedek Uyanma Ağı (Opsiyonel)</div>
              <p className="text-[12.5px] text-muted leading-relaxed">
                Render bakım nedeniyle yeniden başlatırsa diye ücretsiz{' '}
                <strong className="text-ink">cron-job.org</strong> veya GitHub Actions ile bu
                adresi her 10 dakikada bir çağırabilirsin:
              </p>
              <div className="flex gap-2">
                <input
                  readOnly
                  value={externalPingUrl}
                  className="field-input font-mono text-[11.5px] bg-surface-subtle"
                />
                <button
                  type="button"
                  onClick={() => copyText(externalPingUrl)}
                  className="btn-secondary shrink-0 px-3"
                  title="Kopyala"
                >
                  <Copy size={14} />
                </button>
              </div>
            </div>

            {/* Recent Ping Logs */}
            <div className="ledger-card overflow-hidden">
              <div className="px-5 py-3.5 border-b border-border flex items-center justify-between">
                <div className="kicker">Son Ping Kayıtları ({keepAlive.logs.length})</div>
              </div>
              {keepAlive.logs.length === 0 ? (
                <div className="p-6 text-center text-[12.5px] text-muted">
                  Henüz ping kaydı yok. Soldaki &quot;Şimdi Manuel Ping At&quot; ile hemen test
                  edebilirsin.
                </div>
              ) : (
                <div className="divide-y divide-border max-h-56 overflow-y-auto">
                  {keepAlive.logs.map((pl) => (
                    <div
                      key={pl.id}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 text-[12px] font-mono"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold ${
                            pl.ok
                              ? 'bg-success-soft text-success'
                              : 'bg-danger-soft text-danger'
                          }`}
                        >
                          {pl.ok ? `${pl.status_code} OK` : 'HATA'}
                        </span>
                        <span className="text-muted">{pl.latency_ms} ms</span>
                        <span className="text-[10.5px] text-muted uppercase">{pl.source}</span>
                      </div>
                      <span className="text-muted text-[11px] shrink-0">
                        {formatDateTimeTR(pl.pinged_at)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3: ACCOUNT & JWT SECURITY */}
      {section === 'security' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          <div className="xl:col-span-5 space-y-5">
            <div className="ledger-card p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div>
                  <div className="kicker">Yönetici Hesabı</div>
                  <div className="text-base font-bold mt-0.5">{user?.name || 'Yönetici'}</div>
                  <div className="font-mono text-[12px] text-muted">{user?.email}</div>
                </div>
                <span className="font-mono text-[11px] px-2.5 py-1 rounded-full bg-success-soft text-success inline-flex items-center gap-1">
                  <ShieldCheck size={13} /> JWT AKTİF
                </span>
              </div>

              <ul className="text-[12.5px] text-muted space-y-1.5">
                <li>● HttpOnly + SameSite JWT Access (15 dk) &amp; Dönen Refresh Token (7 gün)</li>
                <li>● Scrypt tuzlu şifre özeti + 5 hatalı denemede 15 dk brute-force kilidi</li>
                <li>● AES-256-GCM SMTP şifre kasası, Helmet CSP, CSRF ve SSRF koruması</li>
              </ul>

              <button
                type="button"
                onClick={handleRevokeAll}
                className="btn-secondary w-full text-danger hover:border-danger"
              >
                <LogOut size={14} />
                Tüm Cihazlardaki Oturumları Kapat
              </button>
            </div>

            <form onSubmit={handleChangePassword} className="ledger-card p-5 space-y-3.5">
              <div className="flex items-center justify-between border-b border-border pb-2.5">
                <div>
                  <div className="kicker">Parola Güncelleme</div>
                  <h3 className="text-base font-bold">Şifreyi Değiştir</h3>
                </div>
                <KeyRound size={17} className="text-muted" />
              </div>

              <div>
                <label className="block kicker mb-1">Mevcut Şifre</label>
                <input
                  required
                  type="password"
                  value={currentPw}
                  onChange={(e) => setCurrentPw(e.target.value)}
                  className="field-input font-mono"
                />
              </div>

              <div>
                <label className="block kicker mb-1">Yeni Güçlü Şifre (10+ karakter)</label>
                <input
                  required
                  type="password"
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  placeholder="Büyük/küçük harf + rakam"
                  className="field-input font-mono"
                />
              </div>

              <button type="submit" disabled={changingPw} className="btn-primary w-full">
                {changingPw ? 'Güncelleniyor...' : 'Şifreyi Güncelle'}
              </button>
            </form>
          </div>

          <div className="xl:col-span-7 ledger-card overflow-hidden">
            <div className="p-5 border-b border-border">
              <div className="kicker">Güvenlik Denetim Defteri</div>
              <h3 className="text-lg font-bold mt-0.5">Son Oturum ve Güvenlik Olayları</h3>
            </div>
            <div className="divide-y divide-border max-h-[480px] overflow-y-auto">
              {securityLogs.length === 0 ? (
                <div className="p-8 text-center text-[13px] text-muted">Kayıt yok.</div>
              ) : (
                securityLogs.map((log) => {
                  const meta = EVENT_LABELS[log.event] || {
                    label: log.event,
                    cls: 'bg-surface-subtle text-muted',
                  };
                  return (
                    <div
                      key={log.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`font-mono text-[10.5px] px-2 py-0.5 rounded-full font-medium ${meta.cls}`}
                          >
                            {meta.label}
                          </span>
                          <span className="font-mono text-[12px] text-ink truncate">
                            {log.email || 'Sistem'}
                          </span>
                        </div>
                        <div className="text-[12.5px] text-muted">{log.detail}</div>
                      </div>
                      <div className="sm:text-right shrink-0 font-mono text-[11px] text-muted">
                        <div>{formatDateTimeTR(log.created_at)}</div>
                        <div>IP: {log.ip || 'yerel'}</div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 4: SUPPRESSION / BLACKLIST */}
      {section === 'suppression' && (
        <div className="ledger-card p-5 sm:p-6 space-y-4 max-w-2xl">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div>
              <div className="kicker">Kara Liste / Abonelikten Çıkanlar</div>
              <h2 className="text-lg font-bold mt-0.5">
                Engelli Adresler ({suppression.length})
              </h2>
            </div>
            <ShieldAlert size={18} className="text-muted" />
          </div>

          <form onSubmit={handleAddSuppression} className="flex gap-2">
            <input
              type="email"
              value={newSuppressEmail}
              onChange={(e) => setNewSuppressEmail(e.target.value)}
              placeholder="ornek@firma.com"
              className="field-input font-mono text-[13px]"
            />
            <button type="submit" className="btn-primary shrink-0">
              Kara Listeye Ekle
            </button>
          </form>

          {suppression.length === 0 ? (
            <div className="text-[13px] text-muted py-4">
              Kara listede adres bulunmuyor. Buraya eklenen e-postalara hiçbir kampanyadan mail
              gitmez.
            </div>
          ) : (
            <div className="divide-y divide-border border-t border-border">
              {suppression.map((item) => (
                <div
                  key={item.email}
                  className="py-3 flex items-center justify-between gap-2 text-[13px]"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-ink truncate">{item.email}</div>
                    <div className="text-[11.5px] text-muted">
                      {item.reason} · {formatDateTimeTR(item.created_at)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.removeSuppression(item.email);
                        onToast(`${item.email} kara listeden çıkarıldı.`);
                        api
                          .getSuppression()
                          .then((sup) => setSuppression(Array.isArray(sup) ? sup : []))
                          .catch(() => {});
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'İşlem başarısız', 'err');
                      }
                    }}
                    className="p-1.5 text-muted hover:text-danger"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
