import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CalendarPlus,
  Check,
  CheckCircle2,
  Compass,
  Download,
  ExternalLink,
  Globe,
  Loader2,
  Phone,
  Plus,
  RotateCcw,
  Search,
  Send,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  api,
  downloadAuthenticatedFile,
  type Campaign,
  type CountryGroup,
  type CountryItem,
  type DiscoveryProgress,
  type Lead,
  formatDateTimeTR,
  normalizeDiscoveryProgress,
  safeHttpHref,
  toLocalDateTimeInput,
  toSafeIsoDate,
} from '@/lib/api';

interface LeadsPageProps {
  campaigns: Campaign[];
  onGlobalRefresh: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const LEAD_STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Sırada', cls: 'bg-surface-subtle text-ink' },
  scheduled: { label: 'Tarih Planlı', cls: 'bg-accent-soft text-accent' },
  sending: { label: 'Gönderiliyor...', cls: 'bg-warning-soft text-warning' },
  sent: { label: 'Gönderildi', cls: 'bg-success-soft text-success' },
  failed: { label: 'Hata', cls: 'bg-danger-soft text-danger' },
  unsubscribed: { label: 'Kara Liste', cls: 'bg-surface-subtle text-muted' },
  skipped: { label: 'Atlandı', cls: 'bg-surface-subtle text-muted' },
};

export function LeadsPage({ campaigns, onGlobalRefresh, onToast }: LeadsPageProps) {
  const [selectedCampaignId, setSelectedCampaignId] = useState<number>(campaigns[0]?.id || 0);
  const [keywords, setKeywords] = useState('');
  const [cities, setCities] = useState('');
  const [selectedCountries, setSelectedCountries] = useState<string[]>(['TR']);
  const [allCountries, setAllCountries] = useState<CountryItem[]>([]);
  const [countryGroups, setCountryGroups] = useState<CountryGroup[]>([]);
  const [countrySearch, setCountrySearch] = useState('');
  const [regionFilter, setRegionFilter] = useState('all');
  const [showAllCountries, setShowAllCountries] = useState(false);

  const [maxLeads, setMaxLeads] = useState(60);
  const [multiEmailPerCompany, setMultiEmailPerCompany] = useState(true);
  const [progress, setProgress] = useState<DiscoveryProgress | null>(null);
  const [startingDiscovery, setStartingDiscovery] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const nullPollCountRef = useRef(0);
  const loadLeadsRef = useRef<() => Promise<void>>(async () => {});
  const loadSeqRef = useRef(0);
  const hydratedCampaignIdRef = useRef<number>(0);

  const [leads, setLeads] = useState<Lead[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [countryFilter, setCountryFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sendingId, setSendingId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [savingManual, setSavingManual] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Modals
  const [showManualModal, setShowManualModal] = useState(false);
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [scheduleLead, setScheduleLead] = useState<Lead | null>(null);
  const [bulkScheduleOpen, setBulkScheduleOpen] = useState(false);
  const [scheduleDateInput, setScheduleDateInput] = useState('');

  const [manualForm, setManualForm] = useState({
    company_name: '',
    email: '',
    city: '',
    country: 'TR',
    website: '',
    scheduled_for: '',
  });
  const [csvText, setCsvText] = useState('');

  useEffect(() => {
    api
      .getDiscoveryCountries()
      .then((res) => {
        setAllCountries(Array.isArray(res?.countries) ? res.countries : []);
        setCountryGroups(Array.isArray(res?.groups) ? res.groups : []);
      })
      .catch(() => {});
  }, []);

  // Ensure selectedCampaignId stays valid AND always hydrates keywords/cities/countries on first mount or campaign switch
  useEffect(() => {
    if (campaigns.length === 0) {
      if (selectedCampaignId !== 0) setSelectedCampaignId(0);
      hydratedCampaignIdRef.current = 0;
      return;
    }
    const activeCamp = campaigns.find((c) => c.id === selectedCampaignId) || campaigns[0];
    if (activeCamp.id !== selectedCampaignId) {
      setSelectedCampaignId(activeCamp.id);
    }
    if (hydratedCampaignIdRef.current !== activeCamp.id) {
      hydratedCampaignIdRef.current = activeCamp.id;
      setKeywords(activeCamp.keywords || '');
      setCities(activeCamp.cities || '');
      if (activeCamp.countries) {
        const parsed = activeCamp.countries
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean);
        setSelectedCountries(parsed.length > 0 ? parsed : ['TR']);
      } else {
        setSelectedCountries(['TR']);
      }
    }
  }, [campaigns, selectedCampaignId]);

  const handleCampaignSelect = (id: number) => {
    hydratedCampaignIdRef.current = 0;
    setSelectedCampaignId(id);
    setCountryFilter('all');
    setSelectedIds([]);
    setProgress(null);
    setDiscovering(false);
    nullPollCountRef.current = 0;
  };

  const countryNameMap = useMemo(
    () => new Map(allCountries.map((c) => [c.code, c.name])),
    [allCountries]
  );

  const visibleCountries = useMemo(() => {
    const q = countrySearch.trim().toLowerCase();
    let list = allCountries;
    if (regionFilter !== 'all') {
      list = list.filter((c) => c.region === regionFilter);
    }
    if (q) {
      list = list.filter(
        (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
      );
    }
    return showAllCountries || q || regionFilter !== 'all' ? list : list.slice(0, 24);
  }, [allCountries, countrySearch, regionFilter, showAllCountries]);

  const toggleCountry = (code: string) => {
    setSelectedCountries((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const applyGroup = (codes: string[]) => {
    setSelectedCountries((prev) => {
      const allIncluded = codes.every((c) => prev.includes(c));
      if (allIncluded) {
        const remaining = prev.filter((c) => !codes.includes(c));
        return remaining.length > 0 ? remaining : ['TR'];
      }
      return Array.from(new Set([...prev, ...codes]));
    });
  };

  const selectAllCountries = () => {
    if (allCountries.length === 0) return;
    setSelectedCountries(allCountries.map((c) => c.code));
  };

  const clearCountries = () => {
    setSelectedCountries([]);
  };

  const loadLeads = async () => {
    const seq = ++loadSeqRef.current;
    try {
      const rows = await api.getLeads({
        campaignId: selectedCampaignId || 'all',
        status: statusFilter,
        country: countryFilter,
        search,
      });
      if (seq !== loadSeqRef.current) return;
      const safeRows = Array.isArray(rows) ? rows : [];
      setLeads(safeRows);
      setSelectedIds((prev) => prev.filter((id) => safeRows.some((r) => r.id === id)));
    } catch {
      // ignore transient
    }
  };
  loadLeadsRef.current = loadLeads;

  useEffect(() => {
    loadLeads();
  }, [selectedCampaignId, statusFilter, countryFilter, search]);

  useEffect(() => {
    return () => {
      loadSeqRef.current++;
    };
  }, []);

  useEffect(() => {
    if (!selectedCampaignId) {
      setProgress(null);
      setDiscovering(false);
      return;
    }
    let stop = false;

    const poll = async () => {
      try {
        const res = await api.getDiscoveryStatus(selectedCampaignId);
        if (stop) return;
        const normalized = normalizeDiscoveryProgress(res?.state, selectedCampaignId);
        if (normalized) {
          nullPollCountRef.current = 0;
          setProgress(normalized);
          const running = normalized.status === 'running';
          setDiscovering(running);
          if (!running) {
            loadLeadsRef.current();
            onGlobalRefresh();
          }
        } else if (discovering) {
          nullPollCountRef.current += 1;
          if (nullPollCountRef.current >= 2) {
            setDiscovering(false);
            setProgress(null);
            loadLeadsRef.current();
            onGlobalRefresh();
            onToast(
              'Sunucu yeniden başlatıldığı için aktif tarama durumu sıfırlandı; kaydedilen firmalar yüklendi.'
            );
          }
        } else {
          // Clear stale progress when switching to a campaign with no active/recent scan
          setProgress(null);
        }
      } catch {
        // transient network hiccup — keep polling until recovered
      }
    };

    poll();
    if (!discovering) return;

    const iv = setInterval(poll, 1500);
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
    if (selectedCountries.length === 0) {
      onToast('En az bir hedef ülke seçin.', 'err');
      return;
    }
    if (!keywords.trim()) {
      onToast('Lütfen en az bir sektör veya anahtar kelime yazın (ör. lojistik, nakliye).', 'err');
      return;
    }
    try {
      nullPollCountRef.current = 0;
      setStartingDiscovery(true);
      const res = await api.startDiscovery({
        campaignId: selectedCampaignId,
        keywords: keywords.trim(),
        cities: cities.trim(),
        countries: selectedCountries,
        maxLeads: Math.min(500, Math.max(5, Number(maxLeads) || 60)),
        multiEmailPerCompany,
      });
      const normalized = normalizeDiscoveryProgress(res?.state, selectedCampaignId);
      if (normalized) {
        setProgress(normalized);
        setDiscovering(normalized.status === 'running');
      } else {
        setDiscovering(false);
      }
      onToast(`${selectedCountries.length} ülke için 4 motorlu küresel tarama başlatıldı.`);
    } catch (err) {
      setDiscovering(false);
      onToast(err instanceof Error ? err.message : 'Tarama başlatılamadı', 'err');
    } finally {
      setStartingDiscovery(false);
    }
  };

  const stopDiscovery = async () => {
    if (!selectedCampaignId) return;
    try {
      await api.cancelDiscovery(selectedCampaignId);
      onToast('Tarama durduruluyor; şimdiye kadar bulunan firmalar korundu.');
    } catch {
      // ignore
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
        onToast(`${lead.company_name} (${lead.email}) adresine e-posta gönderildi.`);
      }
      await loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Gönderim başarısız', 'err');
    } finally {
      setSendingId(null);
    }
  };

  const handleRetryFailed = async () => {
    try {
      const res = await api.retryFailedLeads(selectedCampaignId || undefined);
      onToast(`${res.count} hatalı kayıt tekrar gönderim kuyruğuna alındı.`);
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'İşlem başarısız', 'err');
    }
  };

  const handleBulkAction = async (
    action: 'delete' | 'schedule' | 'unsubscribe' | 'reset_pending',
    scheduledForIso?: string
  ) => {
    if (selectedIds.length === 0 || bulkBusy) return;
    if (
      action === 'delete' &&
      !window.confirm(`Seçili ${selectedIds.length} firma kalıcı olarak silinsin mi?`)
    ) {
      return;
    }
    setBulkBusy(true);
    try {
      const res = await api.bulkLeadAction({
        ids: selectedIds,
        action,
        scheduled_for: scheduledForIso,
      });
      setSelectedIds([]);
      setBulkScheduleOpen(false);
      const labelMap = {
        delete: `${res.affected} firma silindi.`,
        schedule: `${res.affected} firma seçtiğin tarihe planlandı.`,
        unsubscribe: `${res.affected} firma kara listeye alındı.`,
        reset_pending: `${res.affected} firma tekrar kuyruğa alındı.`,
      };
      onToast(labelMap[action]);
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Toplu işlem hatası', 'err');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingManual) return;
    if (!selectedCampaignId) {
      onToast('Önce bir kampanya seçin.', 'err');
      return;
    }
    setSavingManual(true);
    try {
      await api.createLead({
        campaignId: selectedCampaignId,
        ...manualForm,
        scheduled_for: toSafeIsoDate(manualForm.scheduled_for),
      });
      setShowManualModal(false);
      setManualForm({
        company_name: '',
        email: '',
        city: '',
        country: 'TR',
        website: '',
        scheduled_for: '',
      });
      onToast('Firma alıcı listesine eklendi.');
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ekleme hatası', 'err');
    } finally {
      setSavingManual(false);
    }
  };

  const handleImportCsv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (importingCsv) return;
    if (!selectedCampaignId) {
      onToast('Önce bir kampanya seçin.', 'err');
      return;
    }
    setImportingCsv(true);
    try {
      const res = await api.importCsv(selectedCampaignId, csvText);
      setShowCsvModal(false);
      setCsvText('');
      onToast(`${res.added} yeni firma eklendi (${res.skipped} geçersiz/mükerrer atlandı).`);
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'CSV aktarma hatası', 'err');
    } finally {
      setImportingCsv(false);
    }
  };

  const handleSaveLeadSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSchedule || bulkBusy) return;
    if (bulkScheduleOpen) {
      const iso = toSafeIsoDate(scheduleDateInput);
      if (!iso) {
        onToast('Lütfen geçerli bir tarih ve saat seçin.', 'err');
        return;
      }
      await handleBulkAction('schedule', iso);
      return;
    }
    if (!scheduleLead) return;
    setSavingSchedule(true);
    try {
      await api.updateLead(scheduleLead.id, {
        scheduled_for: toSafeIsoDate(scheduleDateInput),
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
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleUnsubscribe = async (lead: Lead) => {
    try {
      await api.unsubscribeLead(lead.id);
      onToast(`${lead.email} kara listeye alındı; bir daha mail gitmeyecek.`);
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Kara listeye alınamadı', 'err');
    }
  };

  const handleDelete = async (lead: Lead) => {
    try {
      await api.deleteLead(lead.id);
      onToast(`${lead.company_name} listeden silindi.`);
      loadLeads();
      onGlobalRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Kayıt silinemedi', 'err');
    }
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === leads.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(leads.map((l) => l.id));
    }
  };

  const toggleRowSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const discoveredCountryCodes = useMemo(() => {
    const s = new Set<string>();
    for (const l of leads) {
      if (l.country) s.add(l.country.toUpperCase());
    }
    return Array.from(s).sort();
  }, [leads]);

  const failedCount = useMemo(() => leads.filter((l) => l.status === 'failed').length, [leads]);
  const exportUrl = `/api/leads/export.csv?campaignId=${selectedCampaignId || 'all'}&country=${countryFilter}&status=${statusFilter}`;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="kicker mb-1">02 / 4 Motorlu Küresel Firma &amp; E-posta Tarayıcı</div>
          <h1 className="text-2xl sm:text-[32px] font-bold tracking-tight leading-tight">
            Hedef Kitle Bulucu
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              downloadAuthenticatedFile(exportUrl, 'rotamail-firmalar.csv').catch((err) =>
                onToast(err instanceof Error ? err.message : 'CSV indirilemedi', 'err')
              )
            }
            className="btn-secondary"
          >
            <Download size={15} />
            CSV İndir
          </button>
          <button
            type="button"
            onClick={() => setShowCsvModal(true)}
            className="btn-secondary"
          >
            <Upload size={15} />
            CSV İçe Aktar
          </button>
          <button
            type="button"
            onClick={() => setShowManualModal(true)}
            className="btn-secondary"
          >
            <Plus size={15} />
            Manuel Ekle
          </button>
        </div>
      </div>

      {/* Global Automated Discovery Engine */}
      <div className="ledger-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 pb-4 border-b border-border">
          <div>
            <h2 className="text-lg font-bold flex items-center gap-2">
              <Globe size={18} className="text-accent" />
              Dünya Çapında Otomatik Firma &amp; İletişim Keşfi
            </h2>
            <p className="text-[13.5px] text-muted mt-0.5">
              <strong>Wikidata + OpenStreetMap + Nominatim + Açık Web Keşfi</strong> dörtlü
              motoruyla dünyanın <strong>{allCountries.length || 200}</strong> ülkesinden firmaları
              tarar; çok dilli iletişim ve JSON-LD verilerinden satış/operasyon/info kurumsal
              e-postalarını çıkarıp DNS MX doğrulaması yapar.
            </p>
          </div>
          <span className="font-mono text-[11px] px-2.5 py-1 rounded-full bg-surface-subtle border border-border text-ink self-start md:self-center shrink-0">
            {selectedCountries.length} ÜLKE SEÇİLİ
          </span>
        </div>

        {/* Country Selector: Regional Bulk + Single Country Chips */}
        <div className="space-y-3 p-4 rounded-[8px] bg-surface-subtle border border-border">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="kicker">Hedef Ülkeler (Bölgesel Toplu veya Tek Tek Seçim)</div>
            <div className="flex items-center gap-2 text-[12px]">
              <button
                type="button"
                onClick={selectAllCountries}
                className="text-accent font-medium hover:underline"
              >
                Tüm Dünya ({allCountries.length})
              </button>
              <span className="text-border-strong">·</span>
              <button
                type="button"
                onClick={clearCountries}
                className="text-muted hover:text-ink"
              >
                Temizle
              </button>
            </div>
          </div>

          {/* Regional Bulk Buttons */}
          <div className="flex flex-wrap gap-1.5">
            {countryGroups.map((g) => {
              const allActive =
                g.codes.length > 0 && g.codes.every((c) => selectedCountries.includes(c));
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => applyGroup(g.codes)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[6px] text-[12px] font-medium border transition-colors ${
                    allActive
                      ? 'bg-accent text-accent-contrast border-accent'
                      : 'bg-surface text-ink border-border hover:border-accent'
                  }`}
                >
                  {allActive && <Check size={12} />}
                  <span>{g.label}</span>
                  <span className="font-mono text-[10.5px] opacity-75">({g.codes.length})</span>
                </button>
              );
            })}
          </div>

          {/* Individual Country Picker + Region Filter + Search */}
          <div className="pt-2 border-t border-border space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <div className="relative w-full sm:w-64">
                  <Search
                    size={13}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
                  />
                  <input
                    type="text"
                    value={countrySearch}
                    onChange={(e) => setCountrySearch(e.target.value)}
                    placeholder="Ülke ara (Almanya, DE, Japonya, ABD...)"
                    className="field-input pl-9 py-1 text-[12.5px]"
                  />
                </div>
                <select
                  value={regionFilter}
                  onChange={(e) => setRegionFilter(e.target.value)}
                  className="field-input w-auto py-1 text-[12.5px]"
                >
                  <option value="all">Tüm Bölgeler ({allCountries.length})</option>
                  {countryGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label} ({g.codes.length})
                    </option>
                  ))}
                </select>
              </div>

              {!countrySearch && regionFilter === 'all' && allCountries.length > 24 && (
                <button
                  type="button"
                  onClick={() => setShowAllCountries((v) => !v)}
                  className="text-[12px] font-medium text-accent hover:underline"
                >
                  {showAllCountries
                    ? 'Daha az ülke göster'
                    : `Tüm ülkeleri listele (${allCountries.length})`}
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto pr-1">
              {visibleCountries.map((c) => {
                const active = selectedCountries.includes(c.code);
                return (
                  <button
                    key={c.code}
                    type="button"
                    onClick={() => toggleCountry(c.code)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[12px] border transition-colors ${
                      active
                        ? 'bg-accent-soft text-accent border-accent font-semibold'
                        : 'bg-surface text-muted border-border hover:text-ink hover:border-border-strong'
                    }`}
                  >
                    <span className="font-mono text-[10.5px] opacity-80">{c.code}</span>
                    <span>{c.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Campaign, Keywords, Optional Cities, Target Count */}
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
            <label className="block kicker mb-1.5">Sektör / İş Alanı Anahtar Kelimeleri</label>
            <input
              type="text"
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder="lojistik, freight, spedition, ihracat, makine..."
              className="field-input"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block kicker mb-1.5">
              Şehirler {selectedCountries.length > 1 ? '(Çoklu ülkede otomatik)' : '(Opsiyonel)'}
            </label>
            <input
              type="text"
              value={cities}
              onChange={(e) => setCities(e.target.value)}
              disabled={selectedCountries.length > 1}
              placeholder={
                selectedCountries.length > 1
                  ? 'Ticaret & liman merkezleri taranır'
                  : 'Boş = tüm ülke (veya İstanbul, Hamburg)'
              }
              className="field-input disabled:opacity-60"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block kicker mb-1.5">Hedef Adet (5–500)</label>
            <input
              type="number"
              min={5}
              max={500}
              value={maxLeads}
              onChange={(e) => setMaxLeads(Number(e.target.value))}
              className="field-input font-mono tabular-nums"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1.5">
            <div className="text-[12.5px] text-muted">
              Seçili ülkeler:{' '}
              <strong className="text-ink">
                {selectedCountries.length === 0
                  ? 'Yok'
                  : selectedCountries
                      .slice(0, 7)
                      .map((c) => countryNameMap.get(c) || c)
                      .join(', ') +
                    (selectedCountries.length > 7 ? ` +${selectedCountries.length - 7} ülke` : '')}
              </strong>
            </div>
            <label className="inline-flex items-center gap-2 text-[12.5px] text-muted cursor-pointer select-none">
              <input
                type="checkbox"
                checked={multiEmailPerCompany}
                onChange={(e) => setMultiEmailPerCompany(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>
                Firmadan çoklu departman e-postası al (satış, operasyon, ihracat, info — maks. 3/firma)
              </span>
            </label>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {discovering && (
              <button type="button" onClick={stopDiscovery} className="btn-secondary text-danger">
                <Square size={13} />
                Taramayı Durdur
              </button>
            )}
            <button
              type="button"
              disabled={discovering || startingDiscovery || selectedCountries.length === 0}
              onClick={startDiscovery}
              className="btn-primary min-w-[235px]"
            >
              {discovering || startingDiscovery ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  {startingDiscovery ? 'Başlatılıyor...' : 'Küresel Tarama Sürüyor...'}
                </>
              ) : (
                <>
                  <Compass size={15} />
                  Seçili Ülkeleri Tara ve Bul
                </>
              )}
            </button>
          </div>
        </div>

        {/* Live Discovery Console (100% defensive against partial states) */}
        {progress && (() => {
          const safeLogs = Array.isArray(progress.recentLogs) ? progress.recentLogs : [];
          const src = progress.sources || { wikidata: 0, overpass: 0, nominatim: 0, web: 0 };
          return (
            <div className="rounded-[8px] border border-border bg-surface-subtle p-4 space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13.5px] font-semibold">
                  {progress.status === 'running' ? (
                    <Loader2 size={15} className="animate-spin text-accent shrink-0" />
                  ) : progress.status === 'failed' ? (
                    <AlertCircle size={15} className="text-danger shrink-0" />
                  ) : (
                    <CheckCircle2 size={15} className="text-success shrink-0" />
                  )}
                  <span>{progress.stage || 'Tarama işleniyor...'}</span>
                </div>
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11.5px] tabular-nums">
                  <span className="text-muted">
                    WD:{src.wikidata ?? 0} · OSM:{src.overpass ?? 0} · NOM:{src.nominatim ?? 0} · WEB:{src.web ?? 0}
                  </span>
                  {progress.countriesTotal ? (
                    <span className="text-muted">
                      Ülke: <strong>{progress.countriesScanned ?? 0}/{progress.countriesTotal}</strong>
                    </span>
                  ) : null}
                  <span>
                    Site: <strong>{progress.sitesScanned ?? 0}</strong>
                  </span>
                  <span className="text-success">
                    Eklenen: <strong>{progress.leadsAdded ?? 0}</strong>
                  </span>
                  <span className="text-muted">
                    Mükerrer: <strong>{progress.duplicatesSkipped ?? 0}</strong>
                  </span>
                </div>
              </div>

              {safeLogs.length > 0 && (
                <div className="max-h-44 overflow-y-auto rounded-[6px] bg-bg border border-border p-2.5 font-mono text-[11.5px] space-y-1">
                  {safeLogs.map((l, idx) => (
                    <div key={idx} className="flex gap-2">
                      <span className="text-muted shrink-0">{l.time}</span>
                      <span className="text-ink break-all">{l.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* Leads List */}
      <div className="ledger-card overflow-hidden">
        <div className="p-5 border-b border-border space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <div className="kicker mb-0.5">Alıcı Havuzu ({leads.length} kayıt)</div>
              <h2 className="text-lg font-bold">Bulunan Firmalar ve Gönderim Kuyruğu</h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {failedCount > 0 && (
                <button
                  type="button"
                  onClick={handleRetryFailed}
                  className="btn-secondary py-1.5 text-[12.5px] text-accent border-accent/40"
                >
                  <RotateCcw size={13} />
                  Hatalıları Tekrar Dene ({failedCount})
                </button>
              )}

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
                  className="field-input pl-9 w-48 sm:w-52 py-1.5 text-[13px]"
                />
              </div>

              <select
                value={countryFilter}
                onChange={(e) => setCountryFilter(e.target.value)}
                className="field-input w-auto py-1.5 text-[12.5px] font-mono"
              >
                <option value="all">Tüm Ülkeler</option>
                {Array.from(
                  new Set([
                    ...discoveredCountryCodes,
                    ...selectedCountries,
                    ...(countryFilter !== 'all' ? [countryFilter] : []),
                  ])
                ).map((code) => (
                  <option key={code} value={code}>
                    {code} · {countryNameMap.get(code) || code}
                  </option>
                ))}
              </select>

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

          {/* Bulk Action Bar when rows are selected */}
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-[7px] bg-accent-soft border border-accent/30 text-[12.5px]">
              <span className="font-semibold text-accent">
                {selectedIds.length} firma seçildi
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => {
                    setScheduleLead(null);
                    setScheduleDateInput('');
                    setBulkScheduleOpen(true);
                  }}
                  className="px-2.5 py-1 rounded-[6px] bg-surface border border-border text-ink hover:border-accent inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <CalendarPlus size={13} /> Toplu Tarih Planla
                </button>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => handleBulkAction('reset_pending')}
                  className="px-2.5 py-1 rounded-[6px] bg-surface border border-border text-ink hover:border-accent disabled:opacity-50"
                >
                  Kuyruğa Al
                </button>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => handleBulkAction('unsubscribe')}
                  className="px-2.5 py-1 rounded-[6px] bg-surface border border-border text-warning disabled:opacity-50"
                >
                  Kara Listeye Al
                </button>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => handleBulkAction('delete')}
                  className="px-2.5 py-1 rounded-[6px] bg-surface border border-border text-danger disabled:opacity-50"
                >
                  Sil
                </button>
              </div>
            </div>
          )}
        </div>

        {leads.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <div className="font-display text-lg font-semibold">Bu filtrede firma bulunmuyor</div>
            <p className="text-[13.5px] text-muted">
              Yukarıdan hedef ülkelerini seçip &quot;Seçili Ülkeleri Tara ve Bul&quot; butonuna
              tıklayarak yurt içi ve yurt dışından doğrulanmış kurumsal e-postaları toplayabilirsin.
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
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(lead.id)}
                          onChange={() => toggleRowSelect(lead.id)}
                          className="mt-1 accent-[var(--accent)]"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-[14px] text-ink truncate">
                            {lead.company_name}
                          </div>
                          <div className="font-mono text-[12px] text-muted truncate mt-0.5">
                            {lead.email}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-full font-mono text-[10.5px] font-medium ${meta.cls}`}
                      >
                        {meta.label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted pl-6">
                      <span className="font-mono px-1.5 py-0.5 rounded bg-surface-subtle text-ink">
                        {lead.country || 'TR'}
                      </span>
                      {lead.city && <span>{lead.city}</span>}
                      {lead.quality_score ? (
                        <span className="font-mono text-success">Skor {lead.quality_score}</span>
                      ) : null}
                      {lead.phone && (
                        <span className="font-mono inline-flex items-center gap-1">
                          <Phone size={10} /> {lead.phone}
                        </span>
                      )}
                      {(() => {
                        const safeUrl = safeHttpHref(lead.website);
                        return safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-accent hover:underline truncate max-w-[175px]"
                          >
                            {safeUrl.replace(/^https?:\/\/(www\.)?/i, '')}
                            <ExternalLink size={10} />
                          </a>
                        ) : null;
                      })()}
                      {lead.scheduled_for && lead.status !== 'sent' && (
                        <span className="font-mono text-accent">
                          Plan: {formatDateTimeTR(lead.scheduled_for)}
                        </span>
                      )}
                    </div>

                    {lead.error_message && lead.status === 'failed' && (
                      <div className="pl-6 text-[11.5px] text-danger break-words">
                        Hata: {lead.error_message}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 pt-1 pl-6">
                      {lead.status !== 'sent' &&
                        lead.status !== 'unsubscribed' &&
                        lead.status !== 'sending' && (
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
                                setBulkScheduleOpen(false);
                                setScheduleLead(lead);
                                setScheduleDateInput(toLocalDateTimeInput(lead.scheduled_for));
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[6px] border border-border text-[12px]"
                            >
                              <CalendarPlus size={13} /> Tarih
                            </button>
                          </>
                        )}
                      <button
                        type="button"
                        disabled={lead.status === 'sending'}
                        onClick={() => handleUnsubscribe(lead)}
                        aria-label="Kara listeye al"
                        className="p-1.5 rounded-[6px] border border-border text-muted ml-auto disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <Ban size={14} />
                      </button>
                      <button
                        type="button"
                        disabled={lead.status === 'sending'}
                        onClick={() => handleDelete(lead)}
                        aria-label="Sil"
                        className="p-1.5 rounded-[6px] border border-border text-muted disabled:opacity-40 disabled:cursor-not-allowed"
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
                    <th className="py-2.5 px-3 w-8">
                      <input
                        type="checkbox"
                        checked={leads.length > 0 && selectedIds.length === leads.length}
                        onChange={toggleSelectAll}
                        className="accent-[var(--accent)]"
                      />
                    </th>
                    <th className="py-2.5 px-3">Firma &amp; Kaynak</th>
                    <th className="py-2.5 px-3">E-posta &amp; Skor</th>
                    <th className="py-2.5 px-3">Ülke / Şehir</th>
                    <th className="py-2.5 px-3">Durum / Plan</th>
                    <th className="py-2.5 px-3 text-right">İşlemler</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-[13.5px]">
                  {leads.map((lead) => {
                    const meta = LEAD_STATUS_META[lead.status] || LEAD_STATUS_META.pending;
                    return (
                      <tr key={lead.id} className="hover:bg-surface-subtle/60 transition-colors">
                        <td className="py-3 px-3">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(lead.id)}
                            onChange={() => toggleRowSelect(lead.id)}
                            className="accent-[var(--accent)]"
                          />
                        </td>

                        <td className="py-3 px-3">
                          <div className="font-semibold text-ink">{lead.company_name}</div>
                          <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted mt-0.5">
                            {(() => {
                              const safeUrl = safeHttpHref(lead.website);
                              return safeUrl ? (
                                <a
                                  href={safeUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 hover:text-accent truncate max-w-[175px]"
                                >
                                  {safeUrl.replace(/^https?:\/\/(www\.)?/i, '')}
                                  <ExternalLink size={11} />
                                </a>
                              ) : null;
                            })()}
                            {lead.phone && (
                              <span className="font-mono text-[11px] inline-flex items-center gap-1">
                                <Phone size={10} /> {lead.phone}
                              </span>
                            )}
                            <span className="font-mono text-[10px] uppercase px-1.5 rounded bg-surface-subtle">
                              {lead.source}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <div className="font-mono text-[12.5px] text-ink">{lead.email}</div>
                          <div className="flex items-center gap-2 mt-0.5 font-mono text-[10.5px]">
                            {lead.mx_verified === 1 && (
                              <span className="text-success">MX ✓</span>
                            )}
                            {lead.quality_score ? (
                              <span className="text-muted">Skor {lead.quality_score}/100</span>
                            ) : null}
                          </div>
                        </td>

                        <td className="py-3 px-3 text-[13px] whitespace-nowrap">
                          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-surface-subtle text-ink mr-1.5">
                            {lead.country || 'TR'}
                          </span>
                          <span className="text-muted">{lead.city || '—'}</span>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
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
                          {lead.error_message && lead.status === 'failed' && (
                            <div
                              className="text-[11px] text-danger mt-1 max-w-[180px] truncate"
                              title={lead.error_message}
                            >
                              {lead.error_message}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {lead.status !== 'sent' &&
                              lead.status !== 'unsubscribed' &&
                              lead.status !== 'sending' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setBulkScheduleOpen(false);
                                      setScheduleLead(lead);
                                      setScheduleDateInput(toLocalDateTimeInput(lead.scheduled_for));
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
                                    title="Şimdi gönder"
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
                              disabled={lead.status === 'sending'}
                              onClick={() => handleUnsubscribe(lead)}
                              title="Kara listeye al"
                              className="p-1.5 rounded-[6px] border border-border text-muted hover:text-warning hover:border-warning transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              <Ban size={14} />
                            </button>
                            <button
                              type="button"
                              disabled={lead.status === 'sending'}
                              onClick={() => handleDelete(lead)}
                              title="Sil"
                              className="p-1.5 rounded-[6px] border border-border text-muted hover:text-danger hover:border-danger transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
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
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setShowManualModal(false)}
        >
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={handleSaveManual}
            onClick={(e) => e.stopPropagation()}
            className="ledger-card w-full max-w-md max-h-[90dvh] overflow-y-auto p-6 space-y-4 shadow-2xl"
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
                  placeholder="Firma adı"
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
                  placeholder="info@firma.com"
                  className="field-input font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block kicker mb-1">Ülke</label>
                  <select
                    value={manualForm.country}
                    onChange={(e) => setManualForm({ ...manualForm, country: e.target.value })}
                    className="field-input"
                  >
                    {allCountries.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code} · {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block kicker mb-1">Şehir</label>
                  <input
                    value={manualForm.city}
                    onChange={(e) => setManualForm({ ...manualForm, city: e.target.value })}
                    placeholder="İstanbul / Hamburg"
                    className="field-input"
                  />
                </div>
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
              <button type="submit" disabled={savingManual} className="btn-primary">
                {savingManual ? 'Kaydediliyor...' : 'Kaydet'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CSV Modal */}
      {showCsvModal && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setShowCsvModal(false)}
        >
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={handleImportCsv}
            onClick={(e) => e.stopPropagation()}
            className="ledger-card w-full max-w-lg max-h-[90dvh] overflow-y-auto p-6 space-y-4 shadow-2xl"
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
              Her satıra <code className="font-mono">Firma Adı; eposta@domain.com; Şehir; DE</code>{' '}
              biçiminde yapıştırabilirsin. Kara listedeki ve mükerrer adresler otomatik atlanır.
            </p>
            <textarea
              required
              rows={7}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={`Firma Adi; info@firma.de; Hamburg; DE`}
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
              <button type="submit" disabled={importingCsv} className="btn-primary">
                {importingCsv ? 'Aktarılıyor...' : 'Listeyi Aktar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Individual or Bulk Schedule Modal */}
      {(scheduleLead || bulkScheduleOpen) && (
        <div
          className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => {
            setScheduleLead(null);
            setBulkScheduleOpen(false);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            onSubmit={handleSaveLeadSchedule}
            onClick={(e) => e.stopPropagation()}
            className="ledger-card w-full max-w-md max-h-[90dvh] overflow-y-auto p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <div className="kicker">
                  {bulkScheduleOpen ? 'Toplu Tarih Planlaması' : 'Özel Tarih Planlaması'}
                </div>
                <h3 className="text-lg font-bold">
                  {bulkScheduleOpen
                    ? `Seçili ${selectedIds.length} Firma`
                    : scheduleLead?.company_name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setScheduleLead(null);
                  setBulkScheduleOpen(false);
                }}
                className="p-1 text-muted hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-[13px] text-muted">
              {bulkScheduleOpen
                ? 'Seçtiğin tüm firmalara e-postanın gönderileceği başlangıç tarih ve saatini belirle.'
                : 'Bu firmaya e-postanın tam olarak hangi gün ve saatte gönderileceğini belirle. Boş bırakırsan normal kuyruğa döner.'}
            </p>
            <div>
              <label className="block kicker mb-1">Gönderim Tarihi ve Saati</label>
              <input
                type="datetime-local"
                required={bulkScheduleOpen}
                value={scheduleDateInput}
                onChange={(e) => setScheduleDateInput(e.target.value)}
                className="field-input font-mono"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setScheduleLead(null);
                  setBulkScheduleOpen(false);
                }}
                className="btn-secondary"
              >
                İptal
              </button>
              <button
                type="submit"
                disabled={savingSchedule || bulkBusy}
                className="btn-primary"
              >
                {savingSchedule || bulkBusy ? 'Kaydediliyor...' : 'Tarihi Kaydet'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
