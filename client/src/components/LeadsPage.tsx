import { useEffect, useState } from 'react';
import {
  Ban,
  CalendarPlus,
  CheckCircle2,
  Compass,
  ExternalLink,
  Loader2,
  Plus,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  type Campaign,
  type DiscoveryProgress,
  type Lead,
  formatDateTimeTR,
} from '@/lib/api';

interface LeadsPageProps {
  campaigns: Campaign[];
  onGlobalRefresh: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const LEAD_STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Sırada', cls: 'bg-surface-subtle text-ink' },
  scheduled: { label: 'Tarih Planlı', cls: 'bg-accent-soft text-accent' },
  sent: { label: 'Gönderildi', cls: 'bg-success-soft text-success' },
  failed: { label: 'Hata', cls: 'bg-danger-soft text-danger' },
  unsubscribed: { label: 'Kara Liste', cls: 'bg-surface-subtle text-muted' },
  skipped: { label: 'Atlandı', cls: 'bg-surface-subtle text-muted' },
};

export function LeadsPage({ campaigns, onGlobalRefresh, onToast }: LeadsPageProps) {
  const [selectedCampaignId, setSelectedCampaignId] = useState<number>(campaigns[0]?.id || 0);
  const [keywords, setKeywords] = useState('');
  const [cities, setCities] = useState('');
  const [maxLeads, setMaxLeads] = useState(25);
  const [progress, setProgress] = useState<DiscoveryProgress | null>(null);
  const [discovering, setDiscovering] = useState(false);

  const [leads, setLeads] = useState<Lead[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sendingId, setSendingId] = useState<number | null>(null);

  // Modals
  const [showManualModal, setShowManualModal] = useState(false);
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [scheduleLead, setScheduleLead] = useState<Lead | null>(null);
  const [scheduleDateInput, setScheduleDateInput] = useState('');

  const [manualForm, setManualForm] = useState({
    company_name: '',
    email: '',
    city: '',
    website: '',
    scheduled_for: '',
  });
  const [csvText, setCsvText] = useState('');

  // Sync default campaign selection
  useEffect(() => {
    if (!selectedCampaignId && campaigns.length > 0) {
      const first = campaigns[0];
      setSelectedCampaignId(first.id);
      setKeywords(first.keywords);
      setCities(first.cities);
    }
  }, [campaigns, selectedCampaignId]);

  const handleCampaignSelect = (id: number) => {
    setSelectedCampaignId(id);
    const camp = campaigns.find((c) => c.id === id);
    if (camp) {
      setKeywords(camp.keywords);
      setCities(camp.cities);
    }
  };

  const loadLeads = async () => {
    try {
      const rows = await api.getLeads({
        campaignId: selectedCampaignId || 'all',
        status: statusFilter,
        search,
      });
      setLeads(rows);
    } catch {
      // ignore transient
    }
  };

  useEffect(() => {
    loadLeads();
  }, [selectedCampaignId, statusFilter, search]);

  // Poll discovery progress while running
  useEffect(() => {
    if (!selectedCampaignId) return;
    let stop = false;

    const poll = async () => {
      try {
        const res = await api.getDiscoveryStatus(selectedCampaignId);
        if (stop) return;
        if (res.state) {
          setProgress(res.state);
          const running = res.state.status === 'running';
          setDiscovering(running);
          if (!running) {
            loadLeads();
            onGlobalRefresh();
          }
        }
      } catch {
        // ignore
      }
    };

    poll();
    if (!discovering) return;

    const iv = setInterval(poll, 1400);
    return () => {
      stop = true;
      clearInterval(iv);
    };
  }, [selectedCampaignId, discovering]);

  const startDiscovery = async () => {
    if (!selectedCampaignId) {
      onToast('Önce bir kampanya seçin.', 'err');
      return;
    }
    try {
      setDiscovering(true);
      const res = await api.startDiscovery({
        campaignId: selectedCampaignId,
        keywords,
        cities,
        maxLeads,
      });
      setProgress(res.state);
      onToast('Ücretsiz piyasa taraması başlatıldı — canlı akışı aşağıdan izleyebilirsin.');
    } catch (err) {
      setDiscovering(false);
      onToast(err instanceof Error ? err.message : 'Tarama başlatılamadı', 'err');
    }
  };

  const handleSendNow = async (lead: Lead) => {
    setSendingId(lead.id);
    try {
      const res = await api.sendLeadNow(lead.id);
      if (res.status === 'failed') {
        onToast(`Gönderim hatası: ${res.error}`, 'err');
      } else if (res.status === 'skipped') {
        onToast(`Atlandı: ${res.reason}`);
      } else {
        onToast(
          res.mode === 'dry_run'
            ? `${lead.company_name} için simülasyon gönderimi kaydedildi.`
            : `${lead.company_name} adresine e-posta gönderildi.`
        );
      }
      await loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Gönderim başarısız', 'err');
    } finally {
      setSendingId(null);
    }
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createLead({
        campaignId: selectedCampaignId,
        ...manualForm,
        scheduled_for: manualForm.scheduled_for
          ? new Date(manualForm.scheduled_for).toISOString()
          : null,
      });
      setShowManualModal(false);
      setManualForm({ company_name: '', email: '', city: '', website: '', scheduled_for: '' });
      onToast('Firma alıcı listesine eklendi.');
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ekleme hatası', 'err');
    }
  };

  const handleImportCsv = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.importCsv(selectedCampaignId, csvText);
      setShowCsvModal(false);
      setCsvText('');
      onToast(`${res.added} yeni firma eklendi (${res.skipped} geçersiz/mükerrer atlandı).`);
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'CSV aktarma hatası', 'err');
    }
  };

  const handleSaveLeadSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scheduleLead) return;
    try {
      await api.updateLead(scheduleLead.id, {
        scheduled_for: scheduleDateInput ? new Date(scheduleDateInput).toISOString() : null,
      });
      onToast(
        scheduleDateInput
          ? `${scheduleLead.company_name} için özel gönderim tarihi ayarlandı.`
          : 'Özel gönderim tarihi kaldırıldı.'
      );
      setScheduleLead(null);
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Planlama hatası', 'err');
    }
  };

  const handleUnsubscribe = async (lead: Lead) => {
    await api.unsubscribeLead(lead.id);
    onToast(`${lead.email} kara listeye alındı; bir daha mail gitmeyecek.`);
    loadLeads();
    onGlobalRefresh();
  };

  const handleDelete = async (lead: Lead) => {
    await api.deleteLead(lead.id);
    onToast(`${lead.company_name} listeden silindi.`);
    loadLeads();
    onGlobalRefresh();
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="kicker mb-1">02 / 100% Ücretsiz Otomatik Piyasa Tarayıcı</div>
          <h1 className="text-2xl sm:text-[32px] font-bold tracking-tight leading-tight">
            Hedef Kitle Bulucu
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCsvModal(true)}
            className="btn-secondary"
          >
            <Upload size={15} />
            CSV / Liste Yapıştır
          </button>
          <button
            type="button"
            onClick={() => setShowManualModal(true)}
            className="btn-secondary"
          >
            <Plus size={15} />
            Manuel Firma Ekle
          </button>
        </div>
      </div>

      {/* Automated Free Discovery Engine Card */}
      <div className="ledger-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 pb-4 border-b border-border">
          <div>
            <h2 className="text-lg font-bold">Otomatik Firma ve E-posta Keşfi</h2>
            <p className="text-[13.5px] text-muted mt-0.5">
              OpenStreetMap açık işletme dizinlerini tarar, firmaların kamuya açık web sitelerinden kurumsal e-posta adreslerini çıkarır, DNS MX kaydını doğrular ve mükerrer kayıtları eler.
            </p>
          </div>
          <span className="font-mono text-[11px] px-2.5 py-1 rounded-full bg-success-soft text-success self-start md:self-center shrink-0">
            0 TL · API ANAHTARSIZ
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
          <div className="md:col-span-3">
            <label className="block kicker mb-1.5">Hedef Kampanya</label>
            <select
              value={selectedCampaignId}
              onChange={(e) => handleCampaignSelect(Number(e.target.value))}
              className="field-input"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <label className="block kicker mb-1.5">Sektör / Anahtar Kelimeler</label>
            <input
              type="text"
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="lojistik, nakliye, taşımacılık, antrepo"
              className="field-input"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block kicker mb-1.5">Hedef Şehirler</label>
            <input
              type="text"
              value={cities}
              onChange={(e) => setCities(e.target.value)}
              placeholder="İstanbul, Kocaeli, İzmir"
              className="field-input"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block kicker mb-1.5">Hedef Adet</label>
            <input
              type="number"
              min={5}
              max={100}
              value={maxLeads}
              onChange={(e) => setMaxLeads(Number(e.target.value))}
              className="field-input font-mono tabular-nums"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[12.5px] text-muted">
            İpucu: Kampanya ayarlarında <strong>Otomatik Keşif</strong> açıksa kuyruk 5 firmanın altına düştüğünde sistem kendiliğinden yeni firmalar arar.
          </div>
          <button
            type="button"
            disabled={discovering}
            onClick={startDiscovery}
            className="btn-primary min-w-[230px]"
          >
            {discovering ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                Piyasa Taranıyor...
              </>
            ) : (
              <>
                <Compass size={15} />
                Piyasayı Tara ve E-posta Bul
              </>
            )}
          </button>
        </div>

        {/* Live Discovery Console */}
        {progress && (
          <div className="rounded-[8px] border border-border bg-surface-subtle p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                {progress.status === 'running' ? (
                  <Loader2 size={15} className="animate-spin text-accent" />
                ) : (
                  <CheckCircle2 size={15} className="text-success" />
                )}
                <span>{progress.stage}</span>
              </div>
              <div className="flex items-center gap-4 font-mono text-[12px] tabular-nums">
                <span>
                  Aday: <strong>{progress.candidatesFound}</strong>
                </span>
                <span>
                  Site: <strong>{progress.sitesScanned}</strong>
                </span>
                <span className="text-success">
                  Eklenen: <strong>{progress.leadsAdded}</strong>
                </span>
                <span className="text-muted">
                  Mükerrer: <strong>{progress.duplicatesSkipped}</strong>
                </span>
              </div>
            </div>

            {progress.recentLogs.length > 0 && (
              <div className="max-h-36 overflow-y-auto rounded-[6px] bg-bg border border-border p-2.5 font-mono text-[11.5px] space-y-1">
                {progress.recentLogs.map((l, idx) => (
                  <div key={idx} className="flex gap-2">
                    <span className="text-muted shrink-0">{l.time}</span>
                    <span className="text-ink break-all">{l.message}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Leads List Table */}
      <div className="ledger-card overflow-hidden">
        <div className="p-5 border-b border-border flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="kicker mb-0.5">Alıcı Havuzu ({leads.length} kayıt)</div>
            <h2 className="text-lg font-bold">Bulunan Firmalar ve Gönderim Kuyruğu</h2>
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
                placeholder="Firma, e-posta, şehir..."
                className="field-input pl-9 w-52 py-1.5 text-[13px]"
              />
            </div>

            <div className="flex items-center rounded-[7px] border border-border p-0.5 bg-surface-subtle text-[12px] overflow-x-auto">
              {[
                ['all', 'Tümü'],
                ['pending', 'Sırada'],
                ['scheduled', 'Tarihli'],
                ['sent', 'Gönderildi'],
                ['failed', 'Hata'],
              ].map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setStatusFilter(val)}
                  className={`px-2.5 py-1 rounded-[5px] font-medium transition-colors ${
                    statusFilter === val ? 'bg-surface text-ink' : 'text-muted hover:text-ink'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        </div>

        {leads.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <div className="font-display text-lg font-semibold">Bu filtrede firma bulunmuyor</div>
            <p className="text-[13.5px] text-muted">
              Yukarıdaki "Piyasayı Tara ve E-posta Bul" butonuna tıklayarak sektöründeki firmaları otomatik toplayabilir veya elindeki listeyi CSV ile yapıştırabilirsin.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile Card List */}
            <div className="md:hidden divide-y divide-border">
              {leads.map((lead) => {
                const meta = LEAD_STATUS_META[lead.status] || LEAD_STATUS_META.pending;
                return (
                  <div key={lead.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-[14px] text-ink truncate">
                          {lead.company_name}
                        </div>
                        <div className="font-mono text-[12px] text-muted truncate mt-0.5">
                          {lead.email}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[10.5px] font-medium ${meta.cls}`}
                      >
                        {meta.label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
                      {lead.city && <span>{lead.city}</span>}
                      {lead.mx_verified === 1 && (
                        <span className="font-mono text-success">MX ✓</span>
                      )}
                      {lead.scheduled_for && lead.status !== 'sent' && (
                        <span className="font-mono text-accent">
                          Plan: {formatDateTimeTR(lead.scheduled_for)}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 pt-1">
                      {lead.status !== 'sent' && lead.status !== 'unsubscribed' && (
                        <>
                          <button
                            type="button"
                            disabled={sendingId === lead.id}
                            onClick={() => handleSendNow(lead)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[6px] bg-accent-soft text-accent font-medium text-[12px]"
                          >
                            {sendingId === lead.id ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <Send size={12} />
                            )}
                            Gönder
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setScheduleLead(lead);
                              setScheduleDateInput(
                                lead.scheduled_for
                                  ? new Date(lead.scheduled_for).toISOString().slice(0, 16)
                                  : ''
                              );
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[6px] border border-border text-[12px]"
                          >
                            <CalendarPlus size={13} /> Tarih
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => handleUnsubscribe(lead)}
                        aria-label="Kara listeye al"
                        className="p-1.5 rounded-[6px] border border-border text-muted ml-auto"
                      >
                        <Ban size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(lead)}
                        aria-label="Sil"
                        className="p-1.5 rounded-[6px] border border-border text-muted"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-border bg-surface-subtle text-[11px] font-mono uppercase tracking-[0.07em] text-muted">
                    <th className="py-2.5 px-3.5">Firma</th>
                    <th className="py-2.5 px-3.5">E-posta &amp; Doğrulama</th>
                    <th className="py-2.5 px-3.5">Şehir</th>
                    <th className="py-2.5 px-3.5">Durum / Planlı Tarih</th>
                    <th className="py-2.5 px-3.5 text-right">İşlemler</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-[13.5px]">
                  {leads.map((lead) => {
                    const meta = LEAD_STATUS_META[lead.status] || LEAD_STATUS_META.pending;
                    return (
                      <tr key={lead.id} className="hover:bg-surface-subtle/60 transition-colors">
                        <td className="py-3 px-3.5">
                          <div className="font-semibold text-ink">{lead.company_name}</div>
                          <div className="flex items-center gap-2 text-[12px] text-muted mt-0.5">
                            {lead.website && (
                              <a
                                href={lead.website}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 hover:text-accent truncate max-w-[180px]"
                              >
                                {lead.website.replace(/^https?:\/\/(www\.)?/i, '')}
                                <ExternalLink size={11} />
                              </a>
                            )}
                            <span className="font-mono text-[10px] uppercase px-1.5 py-0.2 rounded bg-surface-subtle">
                              {lead.source}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3.5">
                          <div className="font-mono text-[12.5px] text-ink">{lead.email}</div>
                          {lead.mx_verified === 1 && (
                            <span className="font-mono text-[10.5px] text-success">MX Doğrulandı</span>
                          )}
                        </td>

                        <td className="py-3 px-3.5 text-[13px] text-muted whitespace-nowrap">
                          {lead.city || '—'}
                        </td>

                        <td className="py-3 px-3.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[11px] font-medium ${meta.cls}`}
                          >
                            {meta.label}
                          </span>
                          {lead.scheduled_for && lead.status !== 'sent' && (
                            <div className="font-mono text-[11px] text-accent mt-1">
                              Plan: {formatDateTimeTR(lead.scheduled_for)}
                            </div>
                          )}
                          {lead.sent_at && (
                            <div className="font-mono text-[11px] text-muted mt-1">
                              {formatDateTimeTR(lead.sent_at)}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {lead.status !== 'sent' && lead.status !== 'unsubscribed' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setScheduleLead(lead);
                                    setScheduleDateInput(
                                      lead.scheduled_for
                                        ? new Date(lead.scheduled_for).toISOString().slice(0, 16)
                                        : ''
                                    );
                                  }}
                                  title="Bu firmaya özel gönderim tarihi belirle"
                                  className="p-1.5 rounded-[6px] border border-border hover:border-accent hover:text-accent transition-colors"
                                >
                                  <CalendarPlus size={14} />
                                </button>
                                <button
                                  type="button"
                                  disabled={sendingId === lead.id}
                                  onClick={() => handleSendNow(lead)}
                                  title="Şimdi tek seferlik gönder"
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[6px] bg-accent-soft text-accent font-medium text-[12px] hover:bg-accent hover:text-accent-contrast transition-colors"
                                >
                                  {sendingId === lead.id ? (
                                    <Loader2 size={12} className="animate-spin" />
                                  ) : (
                                    <Send size={12} />
                                  )}
                                  Gönder
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => handleUnsubscribe(lead)}
                              title="Kara listeye al (bir daha mail gitmez)"
                              className="p-1.5 rounded-[6px] border border-border text-muted hover:text-warning hover:border-warning transition-colors"
                            >
                              <Ban size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(lead)}
                              title="Sil"
                              className="p-1.5 rounded-[6px] border border-border text-muted hover:text-danger hover:border-danger transition-colors"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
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

      {/* Manual Lead Modal */}
      {showManualModal && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
          onClick={() => setShowManualModal(false)}
        >
          <form
            onSubmit={handleSaveManual}
            onClick={(e) => e.stopPropagation()}
            className="ledger-card w-full max-w-md p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">Manuel Firma Ekle</h3>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="p-1 text-muted hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block kicker mb-1">Firma Adı *</label>
                <input
                  required
                  value={manualForm.company_name}
                  onChange={(e) => setManualForm({ ...manualForm, company_name: e.target.value })}
                  placeholder="Örn: Marmara Ekspres Lojistik A.Ş."
                  className="field-input"
                />
              </div>
              <div>
                <label className="block kicker mb-1">E-posta Adresi *</label>
                <input
                  required
                  type="email"
                  value={manualForm.email}
                  onChange={(e) => setManualForm({ ...manualForm, email: e.target.value })}
                  placeholder="operasyon@marmaraekspres.com.tr"
                  className="field-input font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block kicker mb-1">Şehir</label>
                  <input
                    value={manualForm.city}
                    onChange={(e) => setManualForm({ ...manualForm, city: e.target.value })}
                    placeholder="İstanbul"
                    className="field-input"
                  />
                </div>
                <div>
                  <label className="block kicker mb-1">Web Sitesi</label>
                  <input
                    value={manualForm.website}
                    onChange={(e) => setManualForm({ ...manualForm, website: e.target.value })}
                    placeholder="https://..."
                    className="field-input"
                  />
                </div>
              </div>
              <div>
                <label className="block kicker mb-1">Özel Gönderim Tarihi (İsteğe Bağlı)</label>
                <input
                  type="datetime-local"
                  value={manualForm.scheduled_for}
                  onChange={(e) => setManualForm({ ...manualForm, scheduled_for: e.target.value })}
                  className="field-input font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="btn-secondary"
              >
                Vazgeç
              </button>
              <button type="submit" className="btn-primary">
                Kaydet
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CSV Modal */}
      {showCsvModal && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
          onClick={() => setShowCsvModal(false)}
        >
          <form
            onSubmit={handleImportCsv}
            onClick={(e) => e.stopPropagation()}
            className="ledger-card w-full max-w-lg p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">CSV / Liste İçe Aktar</h3>
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="p-1 text-muted hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-[13px] text-muted">
              Her satıra <code className="font-mono">Firma Adı; eposta@domain.com; Şehir</code> biçiminde (veya yalnızca e-posta listesi) yapıştırabilirsin. Mükerrer adresler otomatik atlanır.
            </p>
            <textarea
              required
              rows={7}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={`Anadolu Nakliyat; info@anadolunakliyat.com.tr; İstanbul\nEge Konteyner Lojistik; satis@egekonteyner.com; İzmir`}
              className="field-input font-mono text-[12.5px]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCsvModal(false)}
                className="btn-secondary"
              >
                Vazgeç
              </button>
              <button type="submit" className="btn-primary">
                Listeyi Aktar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Individual Lead Schedule Modal */}
      {scheduleLead && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4"
          onClick={() => setScheduleLead(null)}
        >
          <form
            onSubmit={handleSaveLeadSchedule}
            onClick={(e) => e.stopPropagation()}
            className="ledger-card w-full max-w-md p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <div className="kicker">Özel Tarih Planlaması</div>
                <h3 className="text-lg font-bold">{scheduleLead.company_name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setScheduleLead(null)}
                className="p-1 text-muted hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-[13px] text-muted">
              Bu firmaya e-postanın tam olarak hangi gün ve saatte gönderileceğini belirle. Boş bırakırsan normal otomatik kuyruğa döner.
            </p>
            <div>
              <label className="block kicker mb-1">Gönderim Tarihi ve Saati</label>
              <input
                type="datetime-local"
                value={scheduleDateInput}
                onChange={(e) => setScheduleDateInput(e.target.value)}
                className="field-input font-mono"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setScheduleLead(null)}
                className="btn-secondary"
              >
                İptal
              </button>
              <button type="submit" className="btn-primary">
                Tarihi Kaydet
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
