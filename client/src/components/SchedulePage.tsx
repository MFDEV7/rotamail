import { useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  Clock,
  Play,
  Plus,
  Save,
  Trash2,
} from 'lucide-react';
import {
  api,
  type Campaign,
  type ScheduledSlot,
  formatDateTimeTR,
  toLocalDateTimeInput,
  toSafeIsoDate,
} from '@/lib/api';

interface SchedulePageProps {
  campaigns: Campaign[];
  onRefresh: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const SLOT_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Planlandı', cls: 'bg-accent-soft text-accent' },
  running: { label: 'Gönderiliyor', cls: 'bg-warning-soft text-warning' },
  completed: { label: 'Tamamlandı', cls: 'bg-success-soft text-success' },
  cancelled: { label: 'İptal', cls: 'bg-surface-subtle text-muted' },
};

function defaultNextHourLocal() {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SchedulePage({ campaigns, onRefresh, onToast }: SchedulePageProps) {
  const [slots, setSlots] = useState<ScheduledSlot[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<number>(campaigns[0]?.id || 0);

  // Calendar slot form
  const [slotForm, setSlotForm] = useState({
    campaign_id: campaigns[0]?.id || 0,
    run_at: defaultNextHourLocal(),
    batch_size: 20,
    spacing_seconds: 30,
    note: '',
  });

  // Interval drip settings for selected campaign
  const [dripForm, setDripForm] = useState({
    schedule_mode: 'interval' as 'interval' | 'dates' | 'both',
    interval_minutes: 15,
    daily_limit: 40,
    send_window_start: '09:00',
    send_window_end: '18:00',
    start_date: '',
    end_date: '',
  });
  const [savingDrip, setSavingDrip] = useState(false);
  const [addingSlot, setAddingSlot] = useState(false);
  const [togglingCampaign, setTogglingCampaign] = useState(false);
  const hydratedCampIdRef = useRef<number>(0);

  const loadSlots = async () => {
    try {
      const rows = await api.getSlots();
      setSlots(Array.isArray(rows) ? rows : []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadSlots();
  }, []);

  useEffect(() => {
    if (campaigns.length === 0) {
      setSelectedCampaignId(0);
      setSlotForm((prev) => ({ ...prev, campaign_id: 0 }));
      return;
    }
    if (!selectedCampaignId || !campaigns.some((c) => c.id === selectedCampaignId)) {
      hydratedCampIdRef.current = 0;
      setSelectedCampaignId(campaigns[0].id);
    }
    setSlotForm((prev) =>
      !prev.campaign_id || !campaigns.some((c) => c.id === prev.campaign_id)
        ? { ...prev, campaign_id: campaigns[0].id }
        : prev
    );
  }, [campaigns, selectedCampaignId]);

  // Only hydrate drip form when switching selected campaign (never overwrite unsaved edits on 15s polling)
  useEffect(() => {
    if (!selectedCampaignId || hydratedCampIdRef.current === selectedCampaignId) return;
    const camp = campaigns.find((c) => c.id === selectedCampaignId);
    if (camp) {
      hydratedCampIdRef.current = camp.id;
      setDripForm({
        schedule_mode: camp.schedule_mode,
        interval_minutes: camp.interval_minutes,
        daily_limit: camp.daily_limit,
        send_window_start: camp.send_window_start || '09:00',
        send_window_end: camp.send_window_end || '18:00',
        start_date: toLocalDateTimeInput(camp.start_date),
        end_date: toLocalDateTimeInput(camp.end_date),
      });
    }
  }, [selectedCampaignId, campaigns]);

  const handleAddSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingSlot) return;
    const runAtIso = toSafeIsoDate(slotForm.run_at);
    if (!runAtIso) {
      onToast('Lütfen geçerli bir gönderim tarihi ve saati seçin.', 'err');
      return;
    }
    if (!slotForm.campaign_id) {
      onToast('Lütfen önce bir kampanya seçin.', 'err');
      return;
    }
    setAddingSlot(true);
    try {
      await api.createSlot({
        campaign_id: Number(slotForm.campaign_id),
        run_at: runAtIso,
        batch_size: Number(slotForm.batch_size),
        spacing_seconds: Number(slotForm.spacing_seconds),
        note: slotForm.note,
      });
      const slotCamp = campaigns.find((c) => c.id === Number(slotForm.campaign_id));
      setSlotForm((prev) => ({ ...prev, note: '' }));
      onToast(
        slotCamp && slotCamp.status !== 'active'
          ? 'Takvim oturumu eklendi. Not: Gönderimin başlaması için bu kampanyayı aktif etmelisin.'
          : 'Belirli tarih ve saat gönderim oturumu takvime eklendi.'
      );
      loadSlots();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Takvim ekleme hatası', 'err');
    } finally {
      setAddingSlot(false);
    }
  };

  const handleDeleteSlot = async (id: number) => {
    try {
      await api.deleteSlot(id);
      onToast('Planlanmış gönderim takvimden kaldırıldı.');
      loadSlots();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Takvim kaydı silinemedi', 'err');
    }
  };

  const handleSaveDrip = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCampaignId) {
      onToast('Lütfen önce bir kampanya seçin.', 'err');
      return;
    }
    setSavingDrip(true);
    try {
      await api.updateCampaign(selectedCampaignId, {
        schedule_mode: dripForm.schedule_mode,
        interval_minutes: Number(dripForm.interval_minutes),
        daily_limit: Number(dripForm.daily_limit),
        send_window_start: dripForm.send_window_start,
        send_window_end: dripForm.send_window_end,
        start_date: toSafeIsoDate(dripForm.start_date),
        end_date: toSafeIsoDate(dripForm.end_date),
      });
      onToast('Otomatik gönderim aralık ve tarih kuralları güncellendi.');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Kaydedilemedi', 'err');
    } finally {
      setSavingDrip(false);
    }
  };

  const handleToggleSelectedCampaign = async () => {
    if (!selectedCampaignId || togglingCampaign) return;
    setTogglingCampaign(true);
    try {
      const updated = await api.toggleCampaign(selectedCampaignId);
      onToast(
        updated.status === 'active'
          ? 'Kampanya aktif edildi — belirlenen planlara göre gönderim başlayacak.'
          : 'Kampanya duraklatıldı.'
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Kampanya durumu güncellenemedi', 'err');
    } finally {
      setTogglingCampaign(false);
    }
  };

  const selectedCampaign = campaigns.find((c) => c.id === selectedCampaignId);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <div className="kicker mb-1">04 / Esnek Tarih, Saat ve Aralık Kontrolü</div>
        <h1 className="text-2xl sm:text-[32px] font-bold tracking-tight leading-tight">
          Takvim ve Gönderim Planlaması
        </h1>
      </div>

      {/* Asymmetric Split: Calendar Exact-Date Slots (Left 7) + Interval Flow Rules (Right 5) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left: Specific Dates & Times Scheduler */}
        <div className="xl:col-span-7 space-y-5">
          <form onSubmit={handleAddSlot} className="ledger-card p-5 sm:p-6 space-y-4">
            <div className="border-b border-border pb-3">
              <div className="kicker mb-0.5">Tek Seferlik / Çoklu Tarih Planlayıcı</div>
              <h2 className="text-lg font-bold">Belirli Tarih ve Saatte Gönder</h2>
              <p className="text-[13px] text-muted mt-0.5">
                İstediğin gün ve saati seç; vakti geldiğinde sistem kuyruktaki bekleyen firmalara spam yapmadan aralıklı olarak tek seferlik gönderimini tamamlar.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block kicker mb-1">Kampanya</label>
                <select
                  value={slotForm.campaign_id}
                  onChange={(e) =>
                    setSlotForm({ ...slotForm, campaign_id: Number(e.target.value) })
                  }
                  className="field-input"
                >
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block kicker mb-1">Gönderim Tarihi ve Saati *</label>
                <input
                  required
                  type="datetime-local"
                  value={slotForm.run_at}
                  onChange={(e) => setSlotForm({ ...slotForm, run_at: e.target.value })}
                  className="field-input font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block kicker mb-1">Kaç Firmaya Atılsın?</label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={slotForm.batch_size}
                  onChange={(e) => setSlotForm({ ...slotForm, batch_size: Number(e.target.value) })}
                  className="field-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="block kicker mb-1">Mail Arası Bekleme (sn)</label>
                <input
                  type="number"
                  min={15}
                  max={3600}
                  value={slotForm.spacing_seconds}
                  onChange={(e) =>
                    setSlotForm({ ...slotForm, spacing_seconds: Number(e.target.value) })
                  }
                  className="field-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="block kicker mb-1">Not / Etiket</label>
                <input
                  value={slotForm.note}
                  onChange={(e) => setSlotForm({ ...slotForm, note: e.target.value })}
                  placeholder="Örn: Pazartesi sabah grubu"
                  className="field-input"
                />
              </div>
            </div>

            <div className="flex justify-end">
              <button type="submit" disabled={addingSlot} className="btn-primary">
                <Plus size={15} />
                {addingSlot ? 'Ekleniyor...' : 'Takvime Gönderim Ekle'}
              </button>
            </div>
          </form>

          {/* Planned Calendar Queue */}
          <div className="ledger-card overflow-hidden">
            <div className="p-5 border-b border-border flex items-center justify-between">
              <div>
                <div className="kicker">Planlanmış Oturumlar</div>
                <h3 className="text-base font-bold mt-0.5">Gönderim Takvimi ({slots.length})</h3>
              </div>
              <CalendarClock size={18} className="text-muted" />
            </div>

            {slots.length === 0 ? (
              <div className="p-8 text-center text-[13.5px] text-muted">
                Henüz takvime eklenmiş tarih yok. Yukarıdan istediğin gün ve saat için bir veya birden fazla gönderim planı ekleyebilirsin.
              </div>
            ) : (
              <div className="divide-y divide-border">
                {slots.map((slot) => {
                  const meta = SLOT_STATUS[slot.status] || SLOT_STATUS.pending;
                  return (
                    <div
                      key={slot.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-surface-subtle/50 transition-colors"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[13px] font-semibold text-ink">
                            {formatDateTimeTR(slot.run_at)}
                          </span>
                          <span
                            className={`font-mono text-[10.5px] font-medium px-2 py-0.5 rounded-full ${meta.cls}`}
                          >
                            {meta.label}
                          </span>
                          {slot.campaign_status &&
                            slot.campaign_status !== 'active' &&
                            (slot.status === 'pending' || slot.status === 'running') && (
                              <span className="font-mono text-[10.5px] font-medium px-2 py-0.5 rounded-full bg-warning-soft text-warning">
                                Kampanya Duraklatıldı
                              </span>
                            )}
                        </div>
                        <div className="text-[13px] text-muted">
                          <strong className="text-ink">{slot.campaign_name}</strong> ·{' '}
                          {slot.batch_size} firma ({slot.spacing_seconds} sn aralık)
                          {slot.note ? ` · ${slot.note}` : ''}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 self-end sm:self-center">
                        <div className="font-mono text-[12px] tabular-nums text-muted">
                          {slot.sent_count} / {slot.batch_size}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteSlot(slot.id)}
                          title="Takvimden kaldır"
                          className="p-1.5 rounded-[6px] border border-border text-muted hover:text-danger hover:border-danger transition-colors"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Continuous Automated Interval Rules */}
        <form onSubmit={handleSaveDrip} className="xl:col-span-5 ledger-card p-5 sm:p-6 space-y-4 h-fit">
          <div className="border-b border-border pb-3 flex items-start justify-between gap-2">
            <div>
              <div className="kicker mb-0.5">Kendi Kendine Çalışan Akış</div>
              <h2 className="text-lg font-bold">Otomatik Aralık Kuralları</h2>
            </div>
            <Clock size={18} className="text-muted mt-1" />
          </div>

          <div>
            <label className="block kicker mb-1">Ayarlanacak Kampanya</label>
            <select
              value={selectedCampaignId}
              onChange={(e) => setSelectedCampaignId(Number(e.target.value))}
              className="field-input"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.status === 'active' ? 'Aktif' : 'Duraklatıldı'})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block kicker mb-1">Çalışma Modu</label>
            <select
              value={dripForm.schedule_mode}
              onChange={(e) =>
                setDripForm({
                  ...dripForm,
                  schedule_mode: e.target.value as 'interval' | 'dates' | 'both',
                })
              }
              className="field-input"
            >
              <option value="interval">Otomatik Aralıklı Akış (Sürekli)</option>
              <option value="dates">Yalnızca Takvimde Seçtiğim Tarihler</option>
              <option value="both">Hem Aralıklı Akış Hem Seçili Tarihler</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block kicker mb-1">Gönderim Aralığı (dk)</label>
              <input
                type="number"
                min={1}
                max={1440}
                value={dripForm.interval_minutes}
                onChange={(e) =>
                  setDripForm({ ...dripForm, interval_minutes: Number(e.target.value) })
                }
                className="field-input font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block kicker mb-1">Günlük Maks. Mail</label>
              <input
                type="number"
                min={1}
                max={500}
                value={dripForm.daily_limit}
                onChange={(e) =>
                  setDripForm({ ...dripForm, daily_limit: Number(e.target.value) })
                }
                className="field-input font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block kicker mb-1">Mesai Başlangıcı</label>
              <input
                type="time"
                value={dripForm.send_window_start}
                onChange={(e) => setDripForm({ ...dripForm, send_window_start: e.target.value })}
                className="field-input font-mono"
              />
            </div>
            <div>
              <label className="block kicker mb-1">Mesai Bitişi</label>
              <input
                type="time"
                value={dripForm.send_window_end}
                onChange={(e) => setDripForm({ ...dripForm, send_window_end: e.target.value })}
                className="field-input font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-border">
            <div>
              <label className="block kicker mb-1">Başlangıç Tarihi (Opsiyonel)</label>
              <input
                type="datetime-local"
                value={dripForm.start_date}
                onChange={(e) => setDripForm({ ...dripForm, start_date: e.target.value })}
                className="field-input font-mono text-[12.5px]"
              />
            </div>
            <div>
              <label className="block kicker mb-1">Bitiş Tarihi (Opsiyonel)</label>
              <input
                type="datetime-local"
                value={dripForm.end_date}
                onChange={(e) => setDripForm({ ...dripForm, end_date: e.target.value })}
                className="field-input font-mono text-[12.5px]"
              />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2 pt-2">
            <button type="submit" disabled={savingDrip} className="btn-primary flex-1">
              <Save size={15} />
              Kuralları Kaydet
            </button>
            {selectedCampaign && (
              <button
                type="button"
                disabled={togglingCampaign}
                onClick={handleToggleSelectedCampaign}
                className="btn-secondary"
              >
                <Play size={14} />
                {selectedCampaign.status === 'active' ? 'Duraklat' : 'Kampanyayı Aktif Et'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
