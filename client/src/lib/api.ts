export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: string;
}

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
  user: AuthUser | null;
}

export interface PingLog {
  id: number;
  target_url: string;
  status_code: number;
  ok: number;
  latency_ms: number;
  source: string;
  error_message: string;
  pinged_at: string;
}

export interface KeepAliveOverview {
  config: {
    keepalive_enabled: boolean;
    keepalive_url: string;
    keepalive_interval_minutes: number;
    keepalive_run_scheduler: boolean;
  };
  runtime: {
    active: boolean;
    intervalMinutes: number;
    targetUrl: string;
    effectiveUrl: string;
    nextPingAt: string | null;
    lastPingAt: string | null;
    lastOk: boolean | null;
    lastStatusCode: number | null;
    lastLatencyMs: number | null;
    lastError: string | null;
  };
  environment: {
    dbDriver: 'turso' | 'local_sqlite';
    isTurso: boolean;
    isRender: boolean;
    renderExternalUrl: string;
    hasCronSecret: boolean;
  };
  logs: PingLog[];
}

export interface SecurityLog {
  id: number;
  event: string;
  email: string;
  ip: string;
  user_agent: string;
  detail: string;
  created_at: string;
}

export interface CountryItem {
  code: string;
  name: string;
  region: string;
  lang: string;
}

export interface CountryGroup {
  id: string;
  label: string;
  codes: string[];
}

export interface Campaign {
  id: number;
  name: string;
  company_name: string;
  sector: string;
  keywords: string;
  cities: string;
  countries?: string;
  subject: string;
  body_text: string;
  status: 'active' | 'paused' | 'completed';
  schedule_mode: 'interval' | 'dates' | 'both';
  interval_minutes: number;
  daily_limit: number;
  send_window_start: string;
  send_window_end: string;
  start_date: string | null;
  end_date: string | null;
  single_send_only: number;
  auto_discover: number;
  auto_discover_interval_hours: number;
  last_discovery_at: string | null;
  last_sent_at: string | null;
  created_at: string;
  updated_at: string;
  total_leads?: number;
  pending_leads?: number;
  sent_leads?: number;
  failed_leads?: number;
}

export interface Lead {
  id: number;
  campaign_id: number;
  campaign_name?: string;
  company_name: string;
  email: string;
  website: string;
  phone: string;
  city: string;
  country?: string;
  sector: string;
  source: string;
  mx_verified: number;
  quality_score?: number;
  status: 'pending' | 'scheduled' | 'sending' | 'sent' | 'failed' | 'unsubscribed' | 'skipped';
  scheduled_for: string | null;
  sent_at: string | null;
  error_message: string | null;
  created_at: string;
}

export interface ScheduledSlot {
  id: number;
  campaign_id: number;
  campaign_name?: string;
  campaign_status?: string;
  run_at: string;
  batch_size: number;
  spacing_seconds: number;
  note: string;
  status: 'pending' | 'running' | 'completed' | 'cancelled';
  sent_count: number;
  created_at: string;
}

export interface DispatchLog {
  id: number;
  campaign_id: number;
  campaign_name: string;
  lead_id: number | null;
  company_name: string;
  recipient_email: string;
  subject: string;
  body_preview: string;
  status: 'sent' | 'simulated' | 'failed' | 'skipped';
  mode: 'live' | 'dry_run';
  message_id: string | null;
  error_message: string | null;
  sent_at: string;
}

export interface AppSettings {
  smtp_provider: string;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  smtp_user: string;
  smtp_pass: string;
  smtp_pass_configured?: boolean;
  from_name: string;
  from_email: string;
  reply_to: string;
  scheduler_enabled: boolean;
  global_daily_limit: number;
  include_unsubscribe_footer: boolean;
  unsubscribe_text: string;
}

export interface DashboardData {
  metrics: {
    monthSent: number;
    prevMonthSent: number;
    todaySent: number;
    globalDailyLimit: number;
    totalSent: number;
    totalFailed: number;
    successRate: number;
    totalLeads: number;
    pendingLeads: number;
    activeCampaigns: number;
    totalCampaigns: number;
  };
  smtpConfigured: boolean;
  schedulerEnabled: boolean;
  schedulerState: {
    started: boolean;
    lastTickAt: string | null;
    lastAction: string;
    lastSentAt: string | null;
  };
  dailySeries: Array<{
    date: string;
    label: string;
    sent: number;
    failed: number;
  }>;
  monthlySeries: Array<{
    month: string;
    sent: number;
    failed: number;
  }>;
  recentLogs: DispatchLog[];
  upcomingSlots: ScheduledSlot[];
  scheduledLeads: Array<{
    id: number;
    company_name: string;
    email: string;
    scheduled_for: string;
    campaign_name: string;
    campaign_status?: string;
  }>;
}

export interface DiscoveryProgress {
  runId: number;
  campaignId: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  stage: string;
  candidatesFound: number;
  sitesScanned: number;
  leadsAdded: number;
  duplicatesSkipped: number;
  invalidSkipped: number;
  countriesTotal?: number;
  countriesScanned?: number;
  sources?: { wikidata: number; overpass: number; nominatim: number; web?: number };
  recentLogs: Array<{ time: string; message: string }>;
  startedAt: string;
  finishedAt: string | null;
}

export function normalizeDiscoveryProgress(
  raw: Partial<DiscoveryProgress> | null | undefined,
  fallbackCampaignId = 0
): DiscoveryProgress | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawSources = raw.sources && typeof raw.sources === 'object' ? raw.sources : undefined;
  return {
    runId: Number(raw.runId) || 0,
    campaignId: Number(raw.campaignId) || fallbackCampaignId,
    status:
      raw.status === 'running' ||
      raw.status === 'completed' ||
      raw.status === 'failed' ||
      raw.status === 'cancelled'
        ? raw.status
        : 'running',
    stage: typeof raw.stage === 'string' && raw.stage.trim() ? raw.stage : 'Tarama hazırlanıyor...',
    candidatesFound: Number(raw.candidatesFound) || 0,
    sitesScanned: Number(raw.sitesScanned) || 0,
    leadsAdded: Number(raw.leadsAdded) || 0,
    duplicatesSkipped: Number(raw.duplicatesSkipped) || 0,
    invalidSkipped: Number(raw.invalidSkipped) || 0,
    countriesTotal: raw.countriesTotal != null ? Number(raw.countriesTotal) || 0 : undefined,
    countriesScanned: raw.countriesScanned != null ? Number(raw.countriesScanned) || 0 : undefined,
    sources: {
      wikidata: Number(rawSources?.wikidata) || 0,
      overpass: Number(rawSources?.overpass) || 0,
      nominatim: Number(rawSources?.nominatim) || 0,
      web: Number(rawSources?.web) || 0,
    },
    recentLogs: Array.isArray(raw.recentLogs)
      ? raw.recentLogs.filter(
          (l): l is { time: string; message: string } =>
            Boolean(l) && typeof l.message === 'string'
        )
      : [],
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : new Date().toISOString(),
    finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null,
  };
}

let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

// Single-flight refresh promise so concurrent 401s coalesce into ONE POST /api/auth/refresh
type RefreshOutcome = 'ok' | 'unauthorized' | 'transient_error';
let refreshInFlight: Promise<RefreshOutcome> | null = null;

async function refreshSession(): Promise<RefreshOutcome> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async (): Promise<RefreshOutcome> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'RotaMail',
        },
      });
      if (res.ok) return 'ok';
      if (res.status === 401 || res.status === 403) return 'unauthorized';
      return 'transient_error';
    } catch {
      return 'transient_error';
    } finally {
      clearTimeout(timer);
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

async function fetchWithTimeout(
  path: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<Response> {
  const timeoutMs = init?.timeoutMs ?? 35000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(path, {
      credentials: 'include',
      ...init,
      signal: init?.signal || controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'RotaMail',
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Sunucu yanıt süresi aşıldı. Sunucu uyanıyor olabilir; lütfen tekrar deneyin.');
    }
    throw new Error('Sunucuya bağlanılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.');
  } finally {
    clearTimeout(timer);
  }
}

async function request<T>(
  path: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<T> {
  let res = await fetchWithTimeout(path, init);
  let refreshOutcome: RefreshOutcome | null = null;

  // Seamless 15-minute JWT refresh + single retry; never force-logout on transient 502/503/network blips
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    refreshOutcome = await refreshSession();
    if (refreshOutcome === 'ok') {
      res = await fetchWithTimeout(path, init);
    } else if (refreshOutcome === 'transient_error') {
      throw new Error('Sunucu geçici olarak yanıt vermedi; oturumun korundu, lütfen tekrar dene.');
    }
  }

  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    throw new Error(data.error || `Sunucu hatası (${res.status})`);
  }
  return data as T;
}

export async function downloadAuthenticatedFile(path: string, filename: string): Promise<void> {
  let res = await fetchWithTimeout(path, { method: 'GET', timeoutMs: 45000 });
  if (res.status === 401) {
    const outcome = await refreshSession();
    if (outcome === 'ok') {
      res = await fetchWithTimeout(path, { method: 'GET', timeoutMs: 45000 });
    } else if (outcome === 'transient_error') {
      throw new Error('Sunucu geçici olarak yanıt vermedi; lütfen tekrar deneyin.');
    }
  }
  if (res.status === 401) {
    unauthorizedHandler?.();
    throw new Error('Oturum süresi doldu. Lütfen tekrar giriş yapın.');
  }
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `Dosya indirilemedi (${res.status})`);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
}

export function safeHttpHref(raw: string | null | undefined): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    return null;
  } catch {
    return null;
  }
}

export const api = {
  // Auth & Security
  authStatus: () => request<AuthStatus>('/api/auth/status'),
  authSetup: (body: { name: string; email: string; password: string }) =>
    request<{ ok: boolean; user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { email: string; password: string }) =>
    request<{ ok: boolean; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean; message: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  revokeAllSessions: () =>
    request<{ ok: boolean }>('/api/auth/revoke-all', { method: 'POST' }),
  getSecurityLogs: () => request<SecurityLog[]>('/api/security/logs'),

  // Keep-Alive & Server
  getKeepAliveStatus: () => request<KeepAliveOverview>('/api/keepalive/status'),
  saveKeepAliveConfig: (body: {
    keepalive_enabled: boolean;
    keepalive_url: string;
    keepalive_interval_minutes: number;
    keepalive_run_scheduler: boolean;
  }) =>
    request<KeepAliveOverview>('/api/keepalive/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  triggerManualPing: () =>
    request<{
      result: {
        ok: boolean;
        statusCode: number;
        latencyMs: number;
        error: string | null;
        targetUrl?: string;
      };
      overview: KeepAliveOverview;
    }>('/api/keepalive/ping-now', { method: 'POST' }),

  // Dashboard
  getDashboard: () => request<DashboardData>('/api/dashboard'),

  // Campaigns
  getCampaigns: () => request<Campaign[]>('/api/campaigns'),
  createCampaign: (body: Partial<Campaign>) =>
    request<Campaign>('/api/campaigns', { method: 'POST', body: JSON.stringify(body) }),
  updateCampaign: (id: number, body: Partial<Campaign>) =>
    request<Campaign>(`/api/campaigns/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  toggleCampaign: (id: number) =>
    request<Campaign>(`/api/campaigns/${id}/toggle`, { method: 'POST' }),
  deleteCampaign: (id: number) =>
    request<{ ok: boolean }>(`/api/campaigns/${id}`, { method: 'DELETE' }),

  // Leads
  getLeads: (params?: {
    campaignId?: string | number;
    status?: string;
    country?: string;
    search?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.campaignId) qs.set('campaignId', String(params.campaignId));
    if (params?.status) qs.set('status', params.status);
    if (params?.country) qs.set('country', params.country);
    if (params?.search) qs.set('search', params.search);
    const q = qs.toString();
    return request<Lead[]>(`/api/leads${q ? `?${q}` : ''}`);
  },
  createLead: (body: Record<string, unknown>) =>
    request<Lead>('/api/leads', { method: 'POST', body: JSON.stringify(body) }),
  importCsv: (campaignId: number, csvText: string) =>
    request<{ ok: boolean; added: number; skipped: number }>('/api/leads/import-csv', {
      method: 'POST',
      body: JSON.stringify({ campaignId, csvText }),
    }),
  updateLead: (id: number, body: Record<string, unknown>) =>
    request<Lead>(`/api/leads/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteLead: (id: number) =>
    request<{ ok: boolean }>(`/api/leads/${id}`, { method: 'DELETE' }),
  sendLeadNow: (id: number) =>
    request<{ status: string; mode?: string; error?: string; reason?: string }>(
      `/api/leads/${id}/send-now`,
      { method: 'POST' }
    ),
  unsubscribeLead: (id: number) =>
    request<{ ok: boolean }>(`/api/leads/${id}/unsubscribe`, { method: 'POST' }),
  retryFailedLeads: (campaignId?: number) =>
    request<{ ok: boolean; count: number }>('/api/leads/retry-failed', {
      method: 'POST',
      body: JSON.stringify({ campaignId }),
    }),
  bulkLeadAction: (body: {
    ids: number[];
    action: 'delete' | 'schedule' | 'unsubscribe' | 'reset_pending';
    scheduled_for?: string;
  }) =>
    request<{ ok: boolean; affected: number }>('/api/leads/bulk-action', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // Discovery
  getDiscoveryCountries: () =>
    request<{ countries: CountryItem[]; groups: CountryGroup[] }>('/api/discovery/countries'),
  startDiscovery: (body: {
    campaignId: number;
    keywords: string;
    cities: string;
    countries: string[];
    maxLeads: number;
    multiEmailPerCompany?: boolean;
  }) =>
    request<{ started?: boolean; alreadyRunning?: boolean; state: DiscoveryProgress }>(
      '/api/discovery/start',
      { method: 'POST', body: JSON.stringify(body), timeoutMs: 25000 }
    ),
  cancelDiscovery: (campaignId: number) =>
    request<{ ok: boolean; cancelled: boolean }>(`/api/discovery/cancel/${campaignId}`, {
      method: 'POST',
    }),
  getDiscoveryStatus: (campaignId: number) =>
    request<{ state: DiscoveryProgress | null }>(`/api/discovery/status/${campaignId}`, {
      timeoutMs: 15000,
    }),

  // Schedule
  getSlots: () => request<ScheduledSlot[]>('/api/schedule/slots'),
  createSlot: (body: {
    campaign_id: number;
    run_at: string;
    batch_size: number;
    spacing_seconds: number;
    note: string;
  }) => request<ScheduledSlot>('/api/schedule/slots', { method: 'POST', body: JSON.stringify(body) }),
  deleteSlot: (id: number) =>
    request<{ ok: boolean }>(`/api/schedule/slots/${id}`, { method: 'DELETE' }),
  runSchedulerTick: () =>
    request<{ ok: boolean; action: string }>('/api/scheduler/tick', { method: 'POST' }),

  // Logs
  getLogs: (params?: { status?: string; search?: string; campaignId?: string | number }) => {
    const qs = new URLSearchParams();
    if (params?.campaignId) qs.set('campaignId', String(params.campaignId));
    if (params?.status) qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    const q = qs.toString();
    return request<DispatchLog[]>(`/api/logs${q ? `?${q}` : ''}`);
  },

  // Settings
  getSettings: () =>
    request<{
      settings: AppSettings;
      presets: Record<
        string,
        { label: string; host: string; port: number; secure: boolean; transport?: 'https_api' | 'smtp' }
      >;
    }>('/api/settings'),
  saveSettings: (body: Partial<AppSettings>) =>
    request<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  testSmtp: (body?: Partial<AppSettings>) =>
    request<{ ok: boolean; message: string }>('/api/settings/test-smtp', {
      method: 'POST',
      body: JSON.stringify(body || {}),
    }),
  sendTestEmail: (toEmail: string, campaignId?: number | null) =>
    request<{ ok: boolean; message: string }>('/api/settings/send-test', {
      method: 'POST',
      body: JSON.stringify({ toEmail, campaignId }),
    }),

  // Suppression
  getSuppression: () =>
    request<Array<{ email: string; reason: string; created_at: string }>>('/api/suppression'),
  addSuppression: (email: string, reason: string) =>
    request<{ ok: boolean }>('/api/suppression', {
      method: 'POST',
      body: JSON.stringify({ email, reason }),
    }),
  removeSuppression: (email: string) =>
    request<{ ok: boolean }>(`/api/suppression/${encodeURIComponent(email)}`, { method: 'DELETE' }),
};

export function formatDateTimeTR(iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('tr-TR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatNumberTR(n: number | undefined | null) {
  return Number(n || 0).toLocaleString('tr-TR');
}

export function toLocalDateTimeInput(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function toSafeIsoDate(localInput: string | null | undefined): string | null {
  if (!localInput || !String(localInput).trim()) return null;
  const d = new Date(localInput);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}
