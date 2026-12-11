import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CalendarClock,
  Compass,
  Download,
  Eye,
  Pause,
  Play,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  api,
  downloadAuthenticatedFile,
  type DashboardData,
  type DispatchLog,
  formatDateTimeTR,
  formatNumberTR,
} from '@/lib/api';
import type { NavTab } from './Sidebar';

interface OverviewPageProps {
  dashboard: DashboardData | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigate: (tab: NavTab) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const STATUS_META: Record<
  string,
  { label: string; className: string }
> = {
  sent: { label: 'Gönderildi', className: 'bg-success-soft text-success' },
  failed: { label: 'Hata', className: 'bg-danger-soft text-danger' },
  skipped: { label: 'Atlandı', className: 'bg-surface-subtle text-muted' },
};

export function OverviewPage({
  dashboard,
  loading,
  onRefresh,
  onNavigate,
  onToast,
}: OverviewPageProps) {
  const [logs, setLogs] = useState<DispatchLog[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedLog, setSelectedLog] = useState<DispatchLog | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getLogs({ status: statusFilter, search })
      .then((rows) => {
        if (active) setLogs(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    statusFilter,
    search,
    dashboard?.metrics?.totalSent,
    dashboard?.metrics?.totalFailed,
    dashboard?.recentLogs?.[0]?.id,
  ]);

  const toggleScheduler = async () => {
    if (!dashboard) return;
    setBusyAction('toggle');
    try {
      await api.saveSettings({ scheduler_enabled: !dashboard.schedulerEnabled });
      onToast(
        dashboard.schedulerEnabled
          ? 'Otomatik zamanlayıcı duraklatıldı.'
          : 'Otomatik zamanlayıcı etkinleştirildi.'
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'İşlem başarısız', 'err');
    } finally {
      setBusyAction(null);
    }
  };

  const triggerTick = async () => {
    setBusyAction('tick');
    try {
      const res = await api.runSchedulerTick();
      onToast(`Zamanlayıcı kontrol edildi (${res.action}).`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Kontrol hatası', 'err');
    } finally {
      setBusyAction(null);
    }
  };

  if (loading || !dashboard) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-64 ledger-card" />
        <div className="h-24 ledger-card" />
        <div className="h-80 ledger-card" />
      </div>
    );
  }

  const metrics = dashboard.metrics || {
    monthSent: 0,
    prevMonthSent: 0,
    todaySent: 0,
    globalDailyLimit: 50,
    totalSent: 0,
    totalFailed: 0,
    successRate: 100,
    totalLeads: 0,
    pendingLeads: 0,
    activeCampaigns: 0,
    totalCampaigns: 0,
  };
  const dailySeries = Array.isArray(dashboard.dailySeries) ? dashboard.dailySeries : [];
  const upcomingSlots = Array.isArray(dashboard.upcomingSlots) ? dashboard.upcomingSlots : [];
  const scheduledLeads = Array.isArray(dashboard.scheduledLeads) ? dashboard.scheduledLeads : [];
  const dailyPct = Math.min(
    100,
    Math.round(((metrics.todaySent || 0) / Math.max(1, metrics.globalDailyLimit || 1)) * 100)
  );
  const deltaMonth = (metrics.monthSent || 0) - (metrics.prevMonthSent || 0);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="kicker mb-1">01 / Gönderim Raporu ve Canlı Durum</div>
          <h1 className="text-2xl sm:text-[32px] font-bold tracking-tight leading-tight">
            Operasyon Özeti
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              downloadAuthenticatedFile('/api/logs/export.csv', 'rotamail-rapor.csv').catch(
                (err) => onToast(err instanceof Error ? err.message : 'Rapor indirilemedi', 'err')
              )
            }
            className="btn-secondary"
          >
            <Download size={15} strokeWidth={1.8} />
            Raporu CSV İndir
          </button>
          <button
            type="button"
            onClick={() => onNavigate('leads')}
            className="btn-primary"
          >
            <Compass size={15} strokeWidth={1.8} />
            Piyasayı Tara ve Firma Bul
          </button>
        </div>
      </div>

      {/* Prompt only when SMTP isn't configured yet */}
      {!dashboard.smtpConfigured && (
        <div className="ledger-card px-4 py-3 border-l-4 border-l-accent flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-[13.5px]">
            <span className="font-semibold text-ink">Gönderen e-posta henüz bağlanmadı:</span>{' '}
            <span className="text-muted">
              Otomatik gönderimlerin başlayabilmesi için Gmail veya kurumsal SMTP hesabını bir kez tanımla.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="btn-secondary shrink-0 text-[13px] py-1.5"
          >
            SMTP Hesabını Bağla
          </button>
        </div>
      )}

      {/* Dominant Hero Bento (8/4 Split) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Hero Metric + Primary 14-day Chart */}
        <div className="xl:col-span-8 ledger-card p-5 sm:p-6 flex flex-col justify-between gap-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div>
              <div className="kicker mb-1.5">Bu Ay Gönderilen E-posta</div>
              <div className="flex items-baseline gap-3">
                <span className="font-display text-5xl sm:text-[56px] font-bold leading-none tabular-nums">
                  {formatNumberTR(metrics.monthSent)}
                </span>
                <span
                  className={`font-mono text-[12px] font-medium px-2 py-0.5 rounded-full ${
                    deltaMonth >= 0
                      ? 'bg-success-soft text-success'
                      : 'bg-danger-soft text-danger'
                  }`}
                >
                  {deltaMonth >= 0 ? `▲ +${deltaMonth}` : `▼ ${deltaMonth}`} geçen aya göre
                </span>
              </div>
              <p className="text-[13px] text-muted mt-2">
                Toplam tüm zamanlar:{' '}
                <strong className="font-mono text-ink tabular-nums">
                  {formatNumberTR(metrics.totalSent)}
                </strong>{' '}
                gönderim · Spam önleyici tek seferlik kuralı aktif
              </p>
            </div>

            {/* Daily Limit Progress */}
            <div className="sm:w-52 p-3 rounded-[8px] bg-surface-subtle border border-border">
              <div className="flex items-center justify-between text-[12px] mb-1.5">
                <span className="text-muted font-medium">Bugünkü Kota</span>
                <span className="font-mono font-medium tabular-nums">
                  {metrics.todaySent} / {metrics.globalDailyLimit}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-border overflow-hidden">
                <div
                  className="h-full bg-accent transition-all duration-300"
                  style={{ width: `${dailyPct}%` }}
                />
              </div>
              <div className="text-[11px] font-mono text-muted mt-1.5">
                Günlük güvenli gönderim tavanı
              </div>
            </div>
          </div>

          {/* Primary Chart */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <span className="kicker">Son 14 Günlük Gönderim Hacmi (Adet / Gün)</span>
              <span className="font-mono text-[11px] text-muted">
                Günlük otomatik akış + takvim planları
              </span>
            </div>
            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailySeries} margin={{ top: 6, right: 6, left: -20, bottom: 0 }}>
                  <CartesianGrid
                    vertical={false}
                    stroke="var(--border)"
                    strokeOpacity={0.65}
                    strokeDasharray="3 3"
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                    axisLine={{ stroke: 'var(--border)' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fill: 'var(--muted)', fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--surface-subtle)' }}
                    contentStyle={{
                      backgroundColor: 'var(--surface)',
                      borderColor: 'var(--border-strong)',
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono',
                      color: 'var(--text)',
                    }}
                    formatter={(value: number, name: string) => [
                      `${value} e-posta`,
                      name === 'sent' ? 'Gönderilen' : 'Hatalı',
                    ]}
                  />
                  <Bar
                    dataKey="sent"
                    name="sent"
                    fill="var(--accent)"
                    radius={[3, 3, 0, 0]}
                    maxBarSize={28}
                  />
                  <Bar
                    dataKey="failed"
                    name="failed"
                    fill="var(--danger)"
                    radius={[3, 3, 0, 0]}
                    maxBarSize={28}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        {/* Right Live Operations & Upcoming Calendar Column */}
        <div className="xl:col-span-4 flex flex-col gap-5">
          {/* Scheduler Control */}
          <div className="ledger-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="kicker">Otomasyon Motoru</span>
              <span
                className={`font-mono text-[11px] font-medium px-2 py-0.5 rounded-full ${
                  dashboard.schedulerEnabled
                    ? 'bg-success-soft text-success'
                    : 'bg-surface-subtle text-muted'
                }`}
              >
                {dashboard.schedulerEnabled ? 'ÇALIŞIYOR' : 'DURAKLATILDI'}
              </span>
            </div>

            <div className="text-[13.5px] leading-relaxed text-ink">
              {dashboard.schedulerState?.lastAction || 'Zamanlayıcı hazır'}
            </div>

            <div className="text-[11px] font-mono text-muted">
              Son kontrol: {formatDateTimeTR(dashboard.schedulerState?.lastTickAt)}
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={toggleScheduler}
                className="btn-secondary flex-1 text-[13px]"
              >
                {dashboard.schedulerEnabled ? (
                  <>
                    <Pause size={14} /> Duraklat
                  </>
                ) : (
                  <>
                    <Play size={14} /> Başlat
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={triggerTick}
                className="btn-secondary text-[13px]"
                title="Zamanı gelen gönderimleri hemen kontrol et"
              >
                <RefreshCw
                  size={14}
                  className={busyAction === 'tick' ? 'animate-spin' : ''}
                />
                Kontrol Et
              </button>
            </div>
          </div>

          {/* Upcoming Scheduled Dates */}
          <div className="ledger-card p-5 flex-1 flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center justify-between mb-3">
                <span className="kicker">Yaklaşan Takvim Planları</span>
                <button
                  type="button"
                  onClick={() => onNavigate('schedule')}
                  className="text-[12px] font-medium text-accent hover:underline"
                >
                  Tarih Ekle →
                </button>
              </div>

              {upcomingSlots.length === 0 && scheduledLeads.length === 0 ? (
                <div className="p-4 rounded-[8px] bg-surface-subtle border border-dashed border-border text-[13px] text-muted">
                  Henüz belirli bir tarihe planlanmış oturum yok. Takvim sekmesinden istediğin gün ve saat için gönderim ekleyebilirsin.
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {upcomingSlots.slice(0, 4).map((slot) => (
                    <div key={`slot-${slot.id}`} className="py-2.5 flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[13px] font-semibold truncate">
                            {slot.campaign_name}
                          </span>
                          {slot.campaign_status && slot.campaign_status !== 'active' && (
                            <span className="font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-warning-soft text-warning shrink-0">
                              Duraklatıldı
                            </span>
                          )}
                        </div>
                        <div className="text-[12px] text-muted truncate">
                          {slot.note || `${slot.batch_size} firma · ${slot.spacing_seconds} sn aralık`}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono text-[11px] font-medium text-ink">
                          {formatDateTimeTR(slot.run_at)}
                        </div>
                        <div className="font-mono text-[10px] text-accent">
                          {slot.sent_count}/{slot.batch_size}
                        </div>
                      </div>
                    </div>
                  ))}
                  {scheduledLeads.slice(0, 3).map((sl) => (
                    <div key={`lead-${sl.id}`} className="py-2.5 flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[13px] font-medium truncate">{sl.company_name}</span>
                          {sl.campaign_status && sl.campaign_status !== 'active' && (
                            <span className="font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-warning-soft text-warning shrink-0">
                              Duraklatıldı
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-muted truncate">{sl.email}</div>
                      </div>
                      <div className="font-mono text-[11px] text-ink shrink-0">
                        {formatDateTimeTR(sl.scheduled_for)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onNavigate('schedule')}
              className="btn-secondary w-full text-[13px]"
            >
              <CalendarClock size={14} />
              Takvim ve Aralık Ayarlarını Yönet
            </button>
          </div>
        </div>
      </div>

      {/* Compact Hairline KPI Band */}
      <div className="ledger-card grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-border">
        <div className="p-4 sm:p-5">
          <div className="kicker mb-1">Bulunan Toplam Firma</div>
          <div className="font-display text-2xl sm:text-3xl font-bold tabular-nums">
            {formatNumberTR(metrics.totalLeads)}
          </div>
          <div className="text-[12px] text-muted mt-0.5">Tekilleştirilmiş alıcı</div>
        </div>
        <div className="p-4 sm:p-5">
          <div className="kicker mb-1">Sırada Bekleyen</div>
          <div className="font-display text-2xl sm:text-3xl font-bold tabular-nums text-accent">
            {formatNumberTR(metrics.pendingLeads)}
          </div>
          <div className="text-[12px] text-muted mt-0.5">Gönderim kuyruğunda</div>
        </div>
        <div className="p-4 sm:p-5">
          <div className="kicker mb-1">Teslim Başarısı</div>
          <div className="font-display text-2xl sm:text-3xl font-bold tabular-nums">
            %{Number(metrics.successRate ?? 100).toLocaleString('tr-TR')}
          </div>
          <div className="text-[12px] text-muted mt-0.5">
            {formatNumberTR(metrics.totalFailed)} hatalı deneme
          </div>
        </div>
        <div className="p-4 sm:p-5">
          <div className="kicker mb-1">Aktif Kampanya</div>
          <div className="font-display text-2xl sm:text-3xl font-bold tabular-nums">
            {metrics.activeCampaigns}{' '}
            <span className="text-base font-normal text-muted">/ {metrics.totalCampaigns}</span>
          </div>
          <div className="text-[12px] text-muted mt-0.5">Her sektöre uyarlanabilir</div>
        </div>
      </div>

      {/* Dispatch Ledger Table ("Kime Ne Zaman Gönderildi?") */}
      <div className="ledger-card overflow-hidden">
        <div className="p-5 border-b border-border flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="kicker mb-0.5">Gönderim Defteri</div>
            <h2 className="text-lg font-bold">Kime, Ne Zaman Mail Gönderildi?</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Firma, e-posta veya konu ara..."
                className="field-input pl-9 w-56 sm:w-64 py-1.5 text-[13px]"
              />
            </div>

            <div className="flex items-center rounded-[7px] border border-border p-0.5 bg-surface-subtle text-[12px]">
              {[
                ['all', 'Tümü'],
                ['sent', 'Gönderildi'],
                ['failed', 'Hata'],
              ].map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setStatusFilter(val)}
                  className={`px-2.5 py-1 rounded-[5px] font-medium transition-colors ${
                    statusFilter === val
                      ? 'bg-surface text-ink shadow-xs'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        </div>

        {logs.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <div className="font-display text-lg font-semibold">
              Henüz gönderim kaydı bulunmuyor
            </div>
            <p className="text-[14px] text-muted max-w-md mx-auto">
              İlk olarak Hedef Kitle Bulucu sekmesinden lojistik veya seçtiğin başka bir sektördeki firmaları ücretsiz tara, ardından zamanlayıcıyı başlat veya tek tıkla gönder.
            </p>
            <div className="pt-1">
              <button
                type="button"
                onClick={() => onNavigate('leads')}
                className="btn-primary"
              >
                <Compass size={15} />
                İlk Firma Taramasını Başlat
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Mobile Card View */}
            <div className="md:hidden divide-y divide-border">
              {logs.map((log) => {
                const meta = STATUS_META[log.status] || STATUS_META.skipped;
                return (
                  <button
                    key={log.id}
                    type="button"
                    onClick={() => setSelectedLog(log)}
                    className="w-full p-4 text-left hover:bg-surface-subtle/70 transition-colors space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-semibold text-[14px] text-ink truncate">
                        {log.company_name}
                      </div>
                      <span
                        className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[10.5px] font-medium ${meta.className}`}
                      >
                        {meta.label}
                      </span>
                    </div>
                    <div className="font-mono text-[11.5px] text-muted truncate">
                      {log.recipient_email}
                    </div>
                    <div className="text-[12.5px] text-ink/85 truncate">{log.subject}</div>
                    <div className="flex items-center justify-between text-[11px] font-mono text-muted pt-0.5">
                      <span>{log.campaign_name}</span>
                      <span>{formatDateTimeTR(log.sent_at)}</span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Desktop Table View */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border bg-surface-subtle text-[11px] font-mono uppercase tracking-[0.07em] text-muted">
                    <th className="py-2.5 px-4">Tarih / Saat</th>
                    <th className="py-2.5 px-4">Firma &amp; Alıcı</th>
                    <th className="py-2.5 px-4">Kampanya</th>
                    <th className="py-2.5 px-4">Konu</th>
                    <th className="py-2.5 px-4">Durum</th>
                    <th className="py-2.5 px-4 text-right">Detay</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-[13.5px]">
                  {logs.map((log) => {
                    const meta = STATUS_META[log.status] || STATUS_META.skipped;
                    return (
                      <tr
                        key={log.id}
                        onClick={() => setSelectedLog(log)}
                        className="hover:bg-surface-subtle/70 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4 font-mono text-[12px] text-muted whitespace-nowrap tabular-nums">
                          {formatDateTimeTR(log.sent_at)}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-ink">{log.company_name}</div>
                          <div className="font-mono text-[12px] text-muted">
                            {log.recipient_email}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-[13px] text-muted whitespace-nowrap">
                          {log.campaign_name}
                        </td>
                        <td className="py-3 px-4 max-w-[280px] truncate">{log.subject}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[11px] font-medium ${meta.className}`}
                          >
                            {meta.label}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedLog(log);
                            }}
                            className="inline-flex items-center gap-1 text-[12px] text-accent font-medium hover:underline"
                          >
                            <Eye size={13} /> İncele
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Log Detail Modal */}
      {selectedLog && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setSelectedLog(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="ledger-card w-full max-w-xl max-h-[90dvh] overflow-y-auto p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="kicker mb-1">Gönderim Kaydı #{selectedLog.id}</div>
                <h3 className="text-lg font-bold">{selectedLog.company_name}</h3>
                <div className="font-mono text-[12px] text-muted">
                  {selectedLog.recipient_email} · {formatDateTimeTR(selectedLog.sent_at)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="p-1.5 rounded-[6px] hover:bg-surface-subtle text-muted"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-3 rounded-[8px] bg-surface-subtle border border-border space-y-1 text-[13px]">
              <div>
                <span className="text-muted">Kampanya:</span>{' '}
                <strong className="text-ink">{selectedLog.campaign_name}</strong>
              </div>
              <div>
                <span className="text-muted">Konu:</span>{' '}
                <strong className="text-ink">{selectedLog.subject}</strong>
              </div>
              {selectedLog.message_id && (
                <div className="font-mono text-[11px] text-muted break-all">
                  ID: {selectedLog.message_id}
                </div>
              )}
              {selectedLog.error_message && (
                <div className="text-danger text-[12px] font-medium pt-1">
                  Hata: {selectedLog.error_message}
                </div>
              )}
            </div>

            <div>
              <div className="kicker mb-1.5">Gönderilen İçerik</div>
              <pre className="p-4 rounded-[8px] bg-bg border border-border text-[13px] whitespace-pre-wrap font-sans leading-relaxed max-h-72 overflow-y-auto">
                {selectedLog.body_preview}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
