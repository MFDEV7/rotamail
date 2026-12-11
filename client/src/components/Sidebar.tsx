import { useState } from 'react';
import {
  Activity,
  CalendarClock,
  Compass,
  Download,
  LogOut,
  Mail,
  Moon,
  Settings2,
  Smartphone,
  Sun,
  X,
} from 'lucide-react';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import { RotaLogo } from './RotaLogo';

export type NavTab = 'overview' | 'leads' | 'campaigns' | 'schedule' | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  onSelect: (tab: NavTab) => void;
  dark: boolean;
  onToggleDark: () => void;
  smtpConfigured: boolean;
  schedulerEnabled: boolean;
  pendingCount: number;
  authEnabled?: boolean;
  onLogout?: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  shortLabel: string;
  code: string;
  icon: typeof Activity;
}> = [
  { id: 'overview', label: 'Raporlar & Özet', shortLabel: 'Özet', code: '01', icon: Activity },
  { id: 'leads', label: 'Hedef Kitle Bulucu', shortLabel: 'Bulucu', code: '02', icon: Compass },
  { id: 'campaigns', label: 'Kampanya & Mail', shortLabel: 'Mail', code: '03', icon: Mail },
  { id: 'schedule', label: 'Takvim & Planlama', shortLabel: 'Takvim', code: '04', icon: CalendarClock },
  { id: 'settings', label: 'SMTP & Ayarlar', shortLabel: 'Ayarlar', code: '05', icon: Settings2 },
];

export function Sidebar({
  activeTab,
  onSelect,
  dark,
  onToggleDark,
  smtpConfigured,
  schedulerEnabled,
  pendingCount,
  authEnabled,
  onLogout,
  onToast,
}: SidebarProps) {
  const { canNativeInstall, isStandalone, isIos, triggerInstall } = usePwaInstall();
  const [showInstallHelp, setShowInstallHelp] = useState(false);

  const handleInstallClick = async () => {
    if (canNativeInstall) {
      const outcome = await triggerInstall();
      if (outcome === 'installed') {
        onToast('RotaMail cihazına uygulama (PWA) olarak kuruldu.');
      }
      return;
    }
    setShowInstallHelp(true);
  };

  return (
    <>
      {/* Mobile Sticky Top Header */}
      <header className="lg:hidden sticky top-0 z-30 bg-surface/95 backdrop-blur-sm border-b border-border px-4 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <RotaLogo size={32} className="shrink-0" />
          <div className="min-w-0">
            <div className="font-display font-bold text-[15px] leading-tight truncate">
              RotaMail
            </div>
            <div className="flex items-center gap-1.5 mt-0.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  smtpConfigured ? 'bg-success' : 'bg-warning'
                }`}
              />
              <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted">
                {smtpConfigured ? 'SMTP HAZIR' : 'SMTP BEKLİYOR'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {!isStandalone && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="inline-flex items-center gap-1.5 px-2.5 h-9 rounded-[7px] bg-accent-soft text-accent font-medium text-[12px]"
            >
              <Download size={14} />
              <span>Kur</span>
            </button>
          )}
          <button
            type="button"
            onClick={onToggleDark}
            aria-label="Tema değiştir"
            className="w-9 h-9 rounded-[7px] border border-border flex items-center justify-center text-muted hover:text-ink"
          >
            {dark ? <Sun size={16} strokeWidth={1.7} /> : <Moon size={16} strokeWidth={1.7} />}
          </button>
          {authEnabled && onLogout && (
            <button
              type="button"
              onClick={onLogout}
              aria-label="Çıkış yap"
              className="w-9 h-9 rounded-[7px] border border-border flex items-center justify-center text-muted hover:text-danger"
            >
              <LogOut size={15} />
            </button>
          )}
        </div>
      </header>

      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex w-[256px] min-h-screen shrink-0 bg-surface border-r border-border flex-col justify-between sticky top-0 h-screen">
        <div>
          <div className="px-5 py-5 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-3">
              <RotaLogo size={36} className="shrink-0" />
              <div>
                <div className="font-display font-bold text-[17px] leading-tight tracking-tight">
                  RotaMail
                </div>
                <div className="font-mono text-[9.5px] uppercase tracking-[0.06em] text-muted whitespace-nowrap">
                  E-POSTA OTOMASYONU
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onToggleDark}
              aria-label="Tema değiştir"
              className="w-9 h-9 rounded-[7px] border border-border flex items-center justify-center text-muted hover:text-ink hover:bg-surface-subtle transition-colors"
            >
              {dark ? <Sun size={16} strokeWidth={1.7} /> : <Moon size={16} strokeWidth={1.7} />}
            </button>
          </div>

          <nav className="p-3 flex flex-col gap-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect(item.id)}
                  className={`group flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-[7px] text-left text-[14px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-accent-soft text-accent font-semibold'
                      : 'text-ink/80 hover:bg-surface-subtle hover:text-ink'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon
                      size={16}
                      strokeWidth={active ? 2 : 1.6}
                      className={active ? 'text-accent' : 'text-muted group-hover:text-ink'}
                    />
                    <span>{item.label}</span>
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-muted">
                    {item.id === 'leads' && pendingCount > 0 ? pendingCount : item.code}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Desktop Footer: PWA Install + Live Status */}
        <div className="p-4 border-t border-border space-y-3">
          {!isStandalone && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-[7px] border border-border bg-surface-subtle hover:border-accent hover:text-accent text-[12.5px] font-medium transition-colors"
            >
              <Smartphone size={14} />
              <span>Telefon / PC Uygulaması Kur</span>
            </button>
          )}

          <div className="p-3 rounded-[8px] bg-surface-subtle border border-border">
            <div className="flex items-center justify-between mb-1.5">
              <span className="kicker">SMTP Durumu</span>
              <span
                className={`inline-flex items-center gap-1.5 text-[11px] font-mono font-medium px-2 py-0.5 rounded-full ${
                  smtpConfigured
                    ? 'bg-success-soft text-success'
                    : 'bg-warning-soft text-warning'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    smtpConfigured ? 'bg-success' : 'bg-warning'
                  }`}
                />
                {smtpConfigured ? 'BAĞLI' : 'BEKLİYOR'}
              </span>
            </div>
            <p className="text-[12px] text-muted leading-snug">
              {smtpConfigured
                ? 'Kurumsal e-posta sunucun gönderime hazır.'
                : 'Gönderime başlamak için Ayarlar → SMTP bilgilerini gir.'}
            </p>
          </div>

          <div className="flex items-center justify-between px-1 text-[12px]">
            <span className="text-muted">Zamanlayıcı</span>
            <span
              className={`font-mono font-medium ${
                schedulerEnabled ? 'text-success' : 'text-muted'
              }`}
            >
              {schedulerEnabled ? '● AKTİF' : '○ DURAKLATILDI'}
            </span>
          </div>

          {authEnabled && onLogout && (
            <button
              type="button"
              onClick={onLogout}
              className="w-full flex items-center justify-center gap-1.5 py-1.5 text-[12px] text-muted hover:text-danger transition-colors"
            >
              <LogOut size={13} /> Oturumu Kapat
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Native-Style Bottom Tab Bar */}
      <nav
        aria-label="Mobil menü"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-surface/95 backdrop-blur-md border-t border-border pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect(item.id)}
                className={`relative flex flex-col items-center justify-center gap-1 py-2.5 min-h-[58px] transition-colors ${
                  active ? 'text-accent' : 'text-muted'
                }`}
              >
                {active && (
                  <span className="absolute top-0 inset-x-4 h-[2px] rounded-full bg-accent" />
                )}
                <span className="relative">
                  <Icon size={19} strokeWidth={active ? 2.1 : 1.6} />
                  {item.id === 'leads' && pendingCount > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-accent text-accent-contrast font-mono text-[9.5px] font-bold flex items-center justify-center">
                      {pendingCount > 99 ? '99+' : pendingCount}
                    </span>
                  )}
                </span>
                <span className="text-[10.5px] font-medium leading-none">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* PWA Install Instructions Modal (iOS Safari / Desktop fallback) */}
      {showInstallHelp && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setShowInstallHelp(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="ledger-card w-full max-w-md max-h-[90dvh] overflow-y-auto p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="kicker">PWA Uygulama Kurulumu</div>
                <h3 className="text-lg font-bold mt-0.5">
                  RotaMail&apos;i Telefon veya PC&apos;ye Kur
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowInstallHelp(false)}
                className="p-1 text-muted hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>

            {isIos ? (
              <ol className="text-[13.5px] text-muted space-y-2 list-decimal list-inside">
                <li>
                  Safari&apos;nin alt menüsündeki <strong className="text-ink">Paylaş</strong>{' '}
                  ikonuna dokun.
                </li>
                <li>
                  Listeden <strong className="text-ink">Ana Ekrana Ekle</strong> seçeneğine bas.
                </li>
                <li>
                  Sağ üstten <strong className="text-ink">Ekle</strong> dediğinde RotaMail tam
                  ekran uygulama olarak ana ekranında açılır.
                </li>
              </ol>
            ) : (
              <div className="space-y-3 text-[13.5px] text-muted">
                <p>
                  <strong className="text-ink">Android (Chrome / Edge):</strong> Sağ üst menü (⋮) →{' '}
                  <em>Uygulamayı yükle</em> veya <em>Ana ekrana ekle</em>.
                </p>
                <p>
                  <strong className="text-ink">Bilgisayar (Chrome / Edge):</strong> Adres çubuğunun
                  sağındaki <em>Yükle</em> ikonuna tıklayarak masaüstü uygulaması gibi
                  sabitleyebilirsin.
                </p>
                <p className="text-[12px] p-2.5 rounded-[7px] bg-surface-subtle border border-border">
                  Not: Telefondan yerel ağ dışı erişim ve tek tık kurulum için uygulamayı HTTPS
                  adresine (Oracle Cloud / Cloudflare Tunnel vb.) kurduğunda kurulum penceresi
                  otomatik çıkar.
                </p>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowInstallHelp(false)}
                className="btn-primary"
              >
                Tamam
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
