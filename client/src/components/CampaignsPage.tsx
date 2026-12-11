import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Pause,
  Play,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api, type Campaign } from '@/lib/api';

interface CampaignsPageProps {
  campaigns: Campaign[];
  unsubscribeText: string;
  includeUnsubscribe: boolean;
  onRefresh: () => void | Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const VARIABLES = [
  { token: '{{firma_adi}}', label: 'Firma Adı' },
  { token: '{{ulke}}', label: 'Ülke' },
  { token: '{{sehir}}', label: 'Şehir' },
  { token: '{{sektor}}', label: 'Sektör' },
  { token: '{{gonderen_adi}}', label: 'Senin Firman' },
  { token: '{{tarih}}', label: 'Bugünün Tarihi' },
];

function previewRender(
  text: string,
  camp: { cities?: string; sector?: string; company_name?: string }
) {
  const vars: Record<string, string> = {
    firma_adi: '[Alıcı Firma Adı]',
    ulke: '[Ülke]',
    sehir: (camp.cities || '').split(',')[0]?.trim() || '[Şehir]',
    sektor: camp.sector || '[Sektör]',
    gonderen_adi: camp.company_name || '[Senin Firman]',
    tarih: new Date().toLocaleDateString('tr-TR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    }),
  };
  const out = String(text || '');
  return out.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (match, rawKey) => {
    const key = String(rawKey).toLowerCase();
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : match;
  });
}

export function CampaignsPage({
  campaigns,
  unsubscribeText,
  includeUnsubscribe,
  onRefresh,
  onToast,
}: CampaignsPageProps) {
  const [selectedId, setSelectedId] = useState<number | 'new'>(campaigns[0]?.id || 'new');
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const hydratedKeyRef = useRef<string>('');
  const pendingCreatedIdRef = useRef<number | null>(null);

  const [form, setForm] = useState({
    name: '',
    company_name: '',
    sector: '',
    keywords: '',
    cities: '',
    subject: '',
    body_text: '',
    single_send_only: true,
    auto_discover: true,
    auto_discover_interval_hours: 24,
  });

  // Sync form only when switching selected campaign (or first load), never wiping unsaved edits on 15s background polling
  useEffect(() => {
    if (selectedId === 'new') {
      if (hydratedKeyRef.current === 'new') return;
      hydratedKeyRef.current = 'new';
      setForm({
        name: '',
        company_name: '',
        sector: '',
        keywords: '',
        cities: 'İstanbul, Ankara, İzmir',
        subject: '{{firma_adi}} ile İş Birliği Teklifimiz',
        body_text: `Merhaba {{firma_adi}} Yetkilisi,\n\n{{sehir}} bölgesindeki çalışmalarınızı inceledik. {{gonderen_adi}} olarak size özel çözümlerimizi paylaşmak isteriz.\n\nDetaylı bilgi veya teklif almak için bu e-postaya kısaca yanıt vermeniz yeterli.\n\nİyi çalışmalar dileriz,\n{{gonderen_adi}}`,
        single_send_only: true,
        auto_discover: true,
        auto_discover_interval_hours: 24,
      });
      return;
    }

    const exact = campaigns.find((c) => c.id === selectedId);
    if (!exact) {
      // Wait for newly created campaign to arrive from onRefresh() instead of booting back to Campaign #1!
      if (pendingCreatedIdRef.current === selectedId) return;
      if (campaigns.length > 0) {
        setSelectedId(campaigns[0].id);
      } else {
        setSelectedId('new');
      }
      return;
    }

    if (pendingCreatedIdRef.current === exact.id) {
      pendingCreatedIdRef.current = null;
    }

    const key = `camp-${exact.id}`;
    if (hydratedKeyRef.current === key) return;
    hydratedKeyRef.current = key;
    setForm({
      name: exact.name || '',
      company_name: exact.company_name || '',
      sector: exact.sector || '',
      keywords: exact.keywords || '',
      cities: exact.cities || '',
      subject: exact.subject || '',
      body_text: exact.body_text || '',
      single_send_only: Boolean(exact.single_send_only),
      auto_discover: Boolean(exact.auto_discover),
      auto_discover_interval_hours: exact.auto_discover_interval_hours || 24,
    });
  }, [selectedId, campaigns]);

  const insertToken = (token: string) => {
    setForm((prev) => ({ ...prev, body_text: `${prev.body_text}${prev.body_text.endsWith(' ') || !prev.body_text ? '' : ' '}${token}` }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (selectedId === 'new') {
        const created = await api.createCampaign({
          ...form,
          single_send_only: form.single_send_only ? 1 : 0,
          auto_discover: form.auto_discover ? 1 : 0,
        });
        pendingCreatedIdRef.current = created.id;
        hydratedKeyRef.current = `camp-${created.id}`;
        setSelectedId(created.id);
        onToast(`"${created.name}" kampanyası oluşturuldu.`);
      } else {
        await api.updateCampaign(selectedId, {
          ...form,
          single_send_only: form.single_send_only ? 1 : 0,
          auto_discover: form.auto_discover ? 1 : 0,
        });
        onToast('Kampanya ve e-posta şablonu kaydedildi.');
      }
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Kaydetme hatası', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (camp: Campaign) => {
    if (togglingId === camp.id) return;
    setTogglingId(camp.id);
    try {
      const updated = await api.toggleCampaign(camp.id);
      onToast(
        updated.status === 'active'
          ? `"${camp.name}" aktif edildi — zamanlayıcı otomatik gönderecek.`
          : `"${camp.name}" duraklatıldı.`
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Durum değiştirilemedi', 'err');
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async (camp: Campaign) => {
    if (!window.confirm(`"${camp.name}" kampanyası ve bağlı bekleyen kayıtları silinsin mi?`)) {
      return;
    }
    try {
      await api.deleteCampaign(camp.id);
      setSelectedId('new');
      onToast('Kampanya silindi.');
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Silinemedi', 'err');
    }
  };

  const selectedCampaign =
    selectedId !== 'new' ? campaigns.find((c) => c.id === selectedId) : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="kicker mb-1">03 / Çoklu Şirket &amp; E-posta Şablon Tasarımı</div>
          <h1 className="text-2xl sm:text-[32px] font-bold tracking-tight leading-tight">
            Kampanyalar ve Mail Metni
          </h1>
        </div>

        <button
          type="button"
          onClick={() => setSelectedId('new')}
          className="btn-primary"
        >
          <Plus size={15} />
          Yeni Sektör / Kampanya Ekle
        </button>
      </div>

      {/* Campaign Selector Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
        {campaigns.map((camp) => {
          const isSelected = camp.id === selectedId;
          const isActive = camp.status === 'active';
          return (
            <div
              key={camp.id}
              onClick={() => setSelectedId(camp.id)}
              className={`ledger-card p-4 cursor-pointer transition-colors ${
                isSelected ? 'border-accent ring-1 ring-accent' : 'hover:border-border-strong'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono text-[10.5px] uppercase text-muted truncate">
                    {camp.sector}
                  </div>
                  <div className="font-display font-bold text-[16px] truncate mt-0.5">
                    {camp.name}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={togglingId === camp.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggle(camp);
                  }}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-mono text-[11px] font-medium shrink-0 transition-colors disabled:opacity-50 ${
                    isActive
                      ? 'bg-success-soft text-success'
                      : 'bg-surface-subtle text-muted hover:text-ink'
                  }`}
                >
                  {isActive ? <Pause size={11} /> : <Play size={11} />}
                  {isActive ? 'AKTİF' : 'DURAKLATILDI'}
                </button>
              </div>

              <div className="mt-3 pt-3 border-t border-border flex items-center justify-between text-[12px] font-mono tabular-nums text-muted">
                <span>Firma: {camp.total_leads ?? 0}</span>
                <span>Sırada: {camp.pending_leads ?? 0}</span>
                <span className="text-success">Giden: {camp.sent_leads ?? 0}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Asymmetric Split Editor + Live Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <form onSubmit={handleSave} className="xl:col-span-7 ledger-card p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <h2 className="text-lg font-bold">
              {selectedId === 'new' ? 'Yeni Kampanya Oluştur' : 'Kampanya ve Mail Ayarları'}
            </h2>
            {selectedCampaign && (
              <button
                type="button"
                onClick={() => handleDelete(selectedCampaign)}
                className="text-[12px] text-muted hover:text-danger inline-flex items-center gap-1"
              >
                <Trash2 size={13} /> Kampanyayı Sil
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block kicker mb-1">Kampanya Adı *</label>
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Örn: Lojistik & Nakliye İş Birliği"
                className="field-input"
              />
            </div>
            <div>
              <label className="block kicker mb-1">Gönderen Firma Adı</label>
              <input
                value={form.company_name}
                onChange={(e) => setForm({ ...form, company_name: e.target.value })}
                placeholder="Örn: Kuzey Lojistik A.Ş."
                className="field-input"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block kicker mb-1">Hedef Sektör</label>
              <input
                value={form.sector}
                onChange={(e) => setForm({ ...form, sector: e.target.value })}
                placeholder="Lojistik, İnşaat, Tekstil..."
                className="field-input"
              />
            </div>
            <div>
              <label className="block kicker mb-1">Arama Kelimeleri</label>
              <input
                value={form.keywords}
                onChange={(e) => setForm({ ...form, keywords: e.target.value })}
                placeholder="lojistik, nakliye, antrepo"
                className="field-input"
              />
            </div>
            <div>
              <label className="block kicker mb-1">Hedef Şehirler</label>
              <input
                value={form.cities}
                onChange={(e) => setForm({ ...form, cities: e.target.value })}
                placeholder="İstanbul, Kocaeli, İzmir"
                className="field-input"
              />
            </div>
          </div>

          <div className="pt-2 border-t border-border space-y-3">
            <div>
              <label className="block kicker mb-1">E-posta Konu Başlığı *</label>
              <input
                required
                value={form.subject}
                onChange={(e) => setForm({ ...form, subject: e.target.value })}
                placeholder="{{firma_adi}} için çözüm ortaklığı"
                className="field-input font-medium"
              />
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label className="kicker">E-posta İçeriği *</label>
                <div className="flex flex-wrap items-center gap-1">
                  {VARIABLES.map((v) => (
                    <button
                      key={v.token}
                      type="button"
                      onClick={() => insertToken(v.token)}
                      className="font-mono text-[11px] px-2 py-0.5 rounded bg-surface-subtle border border-border hover:border-accent hover:text-accent transition-colors"
                    >
                      + {v.label}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                required
                rows={9}
                value={form.body_text}
                onChange={(e) => setForm({ ...form, body_text: e.target.value })}
                className="field-input leading-relaxed"
              />
            </div>
          </div>

          {/* Anti-Spam & Auto Discovery Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <label className="flex items-start gap-3 p-3 rounded-[8px] bg-surface-subtle border border-border cursor-pointer">
              <input
                type="checkbox"
                checked={form.single_send_only}
                onChange={(e) => setForm({ ...form, single_send_only: e.target.checked })}
                className="mt-1 accent-[var(--accent)]"
              />
              <div>
                <div className="text-[13px] font-semibold flex items-center gap-1.5">
                  <ShieldCheck size={14} className="text-success" />
                  Tek Seferlik Kuralı (Spam Önleyici)
                </div>
                <div className="text-[12px] text-muted">
                  Her alıcıya yalnızca 1 kez mail atar; aynı adrese asla tekrar göndermez.
                </div>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3 rounded-[8px] bg-surface-subtle border border-border cursor-pointer">
              <input
                type="checkbox"
                checked={form.auto_discover}
                onChange={(e) => setForm({ ...form, auto_discover: e.target.checked })}
                className="mt-1 accent-[var(--accent)]"
              />
              <div>
                <div className="text-[13px] font-semibold">Otomatik Piyasa Taraması</div>
                <div className="text-[12px] text-muted">
                  Kuyruktaki firma sayısı 5&apos;in altına düştüğünde otomatik yeni firma bulur.
                </div>
              </div>
            </label>
          </div>

          <div className="flex justify-end pt-2">
            <button type="submit" disabled={saving} className="btn-primary min-w-[180px]">
              {saving ? <Check size={15} /> : <Save size={15} />}
              {selectedId === 'new' ? 'Kampanyayı Oluştur' : 'Değişiklikleri Kaydet'}
            </button>
          </div>
        </form>

        {/* Live Inbox Preview */}
        <div className="xl:col-span-5 ledger-card p-5 sm:p-6 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div>
                <div className="kicker">Canlı Gelen Kutusu Önizlemesi</div>
                <div className="text-[13px] text-muted mt-0.5">
                  Alıcının kendi ekranında göreceği gerçek görünüm
                </div>
              </div>
            </div>

            <div className="rounded-[9px] border border-border bg-bg p-4 space-y-3">
              <div className="space-y-1 text-[12.5px] border-b border-border pb-3">
                <div className="flex gap-2">
                  <span className="text-muted w-16 shrink-0">Kimden:</span>
                  <span className="font-medium text-ink">
                    {form.company_name || '[Gönderen Firma]'}
                  </span>
                </div>
                <div className="flex gap-2">
                  <span className="text-muted w-16 shrink-0">Kime:</span>
                  <span className="font-mono text-[12px] text-muted">
                    alici@firma-domain.com
                  </span>
                </div>
                <div className="flex gap-2">
                  <span className="text-muted w-16 shrink-0">Konu:</span>
                  <span className="font-semibold text-ink">
                    {previewRender(form.subject, form) || '(Konu başlığı)'}
                  </span>
                </div>
              </div>

              <div className="text-[14px] leading-relaxed whitespace-pre-wrap text-ink">
                {previewRender(form.body_text, form)}
              </div>

              {includeUnsubscribe && unsubscribeText && (
                <div className="pt-3 mt-4 border-t border-border text-[11.5px] text-muted leading-relaxed">
                  {unsubscribeText}
                </div>
              )}
            </div>
          </div>

          <div className="p-3.5 rounded-[8px] bg-surface-subtle border border-border text-[12.5px] text-muted">
            <strong className="text-ink">Teslimat ipucu:</strong> Sade metin görünümlü, kısa ve firma adıyla kişiselleştirilmiş B2B e-postalar ağır görselli bültenlere göre Birincil Gelen Kutusu&apos;na çok daha yüksek oranda düşer.
          </div>
        </div>
      </div>
    </div>
  );
}
