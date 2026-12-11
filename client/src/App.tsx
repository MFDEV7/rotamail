import { useCallback, useEffect, useState } from 'react';
import {
  api,
  setUnauthorizedHandler,
  type AppSettings,
  type AuthStatus,
  type AuthUser,
  type Campaign,
  type DashboardData,
} from './lib/api';
import { Sidebar, type NavTab } from './components/Sidebar';
import { OverviewPage } from './components/OverviewPage';
import { LeadsPage } from './components/LeadsPage';
import { CampaignsPage } from './components/CampaignsPage';
import { SchedulePage } from './components/SchedulePage';
import { SettingsPage } from './components/SettingsPage';
import { LoginGate } from './components/LoginGate';
import { ErrorBoundary } from './components/ErrorBoundary';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    const hash = window.location.hash.replace('#', '') as NavTab;
    if (['overview', 'leads', 'campaigns', 'schedule', 'settings'].includes(hash)) {
      return hash;
    }
    return 'overview';
  });

  const [dark, setDark] = useState<boolean>(() => {
    return localStorage.getItem('rotamail-theme') === 'dark';
  });

  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [authError, setAuthError] = useState<string>('');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'err' } | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('rotamail-theme', dark ? 'dark' : 'light');
  }, [dark]);

  // Keep tab in sync with browser / mobile back-forward hash navigation
  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash.replace('#', '') as NavTab;
      if (['overview', 'leads', 'campaigns', 'schedule', 'settings'].includes(hash)) {
        setActiveTab(hash);
      } else {
        setActiveTab('overview');
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const showToast = useCallback((msg: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ msg, tone });
    setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, 4200);
  }, []);

  const checkAuth = useCallback(async () => {
    setAuthError('');
    try {
      const status = await api.authStatus();
      setAuth(status);
      return status;
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Sunucu şu an uyanıyor veya erişilemiyor. Birkaç saniye sonra tekrar deneyin.'
      );
      return null;
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuth((prev) => (prev ? { ...prev, authenticated: false, user: null } : prev));
    });
    checkAuth();
    return () => setUnauthorizedHandler(null);
  }, [checkAuth]);

  const refreshAll = useCallback(async () => {
    try {
      const [dash, camps, setRes] = await Promise.all([
        api.getDashboard(),
        api.getCampaigns(),
        api.getSettings(),
      ]);
      setDashboard(dash);
      setCampaigns(camps);
      setSettings(setRes.settings);
    } catch (err) {
      if (auth?.authenticated) {
        showToast(err instanceof Error ? err.message : 'Sunucu bağlantısı alınamadı', 'err');
      }
    } finally {
      setLoading(false);
    }
  }, [auth?.authenticated, showToast]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    setLoading(true);
    refreshAll();
    const iv = setInterval(refreshAll, 15000);
    return () => clearInterval(iv);
  }, [auth?.authenticated, refreshAll]);

  const handleSelectTab = (tab: NavTab) => {
    setActiveTab(tab);
    window.location.hash = tab;
  };

  const handleAuthenticated = (user: AuthUser) => {
    setAuth({ initialized: true, authenticated: true, user });
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setDashboard(null);
    setCampaigns([]);
    setSettings(null);
    setAuth({ initialized: true, authenticated: false, user: null });
  };

  // Boot spinner or Render cold-start retry screen while checking JWT session
  if (!auth) {
    return (
      <div className="min-h-screen bg-bg text-ink flex items-center justify-center p-4">
        {authError ? (
          <div className="ledger-card max-w-md w-full p-6 space-y-4 text-center">
            <div className="kicker text-accent">Sunucu Bağlantısı</div>
            <h2 className="text-lg font-bold">Sunucu uyanıyor veya yanıt vermedi</h2>
            <p className="text-[13px] text-muted leading-relaxed">{authError}</p>
            <button type="button" onClick={() => checkAuth()} className="btn-primary w-full">
              Tekrar Bağlan
            </button>
          </div>
        ) : (
          <div className="font-mono text-xs uppercase tracking-widest text-muted">
            Oturum doğrulanıyor...
          </div>
        )}
      </div>
    );
  }

  // First-run Setup or JWT Login Gate
  if (!auth.authenticated) {
    return <LoginGate initialized={auth.initialized} onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-bg text-ink">
      <Sidebar
        activeTab={activeTab}
        onSelect={handleSelectTab}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        smtpConfigured={dashboard?.smtpConfigured ?? false}
        schedulerEnabled={dashboard?.schedulerEnabled ?? true}
        pendingCount={dashboard?.metrics?.pendingLeads || 0}
        authEnabled
        onLogout={handleLogout}
        onToast={showToast}
      />

      <main className="flex-1 min-w-0 px-4 pt-5 pb-24 sm:px-8 sm:pt-8 lg:pb-8 max-w-[1440px]">
        <ErrorBoundary key={activeTab} scope={activeTab === 'leads' ? 'Hedef Kitle Bulucu' : activeTab === 'overview' ? 'Operasyon Özeti' : activeTab === 'campaigns' ? 'Kampanyalar' : activeTab === 'schedule' ? 'Takvim Planlama' : 'Ayarlar'} onReset={refreshAll}>
          {activeTab === 'overview' && (
            <OverviewPage
              dashboard={dashboard}
              loading={loading}
              onRefresh={refreshAll}
              onNavigate={handleSelectTab}
              onToast={showToast}
            />
          )}

          {activeTab === 'leads' && (
            <LeadsPage
              campaigns={campaigns}
              onGlobalRefresh={refreshAll}
              onToast={showToast}
            />
          )}

          {activeTab === 'campaigns' && (
            <CampaignsPage
              campaigns={campaigns}
              unsubscribeText={settings?.unsubscribe_text || ''}
              includeUnsubscribe={settings?.include_unsubscribe_footer ?? true}
              onRefresh={refreshAll}
              onToast={showToast}
            />
          )}

          {activeTab === 'schedule' && (
            <SchedulePage
              campaigns={campaigns}
              onRefresh={refreshAll}
              onToast={showToast}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsPage
              campaigns={campaigns}
              user={auth.user}
              onRefresh={refreshAll}
              onLogout={handleLogout}
              onToast={showToast}
            />
          )}
        </ErrorBoundary>
      </main>

      {toast && (
        <div
          role="status"
          className={`fixed bottom-20 lg:bottom-5 right-4 lg:right-5 left-4 sm:left-auto z-50 max-w-md px-4 py-3 rounded-[8px] border shadow-lg text-[13.5px] font-medium ${
            toast.tone === 'err'
              ? 'bg-danger-soft text-danger border-danger/30'
              : 'bg-surface text-ink border-border-strong'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
