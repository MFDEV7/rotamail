import { useState } from 'react';
import { Check, Lock, ShieldCheck, UserPlus } from 'lucide-react';
import { api, type AuthUser } from '@/lib/api';
import { RotaLogo } from './RotaLogo';

interface LoginGateProps {
  initialized: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export function LoginGate({ initialized, onAuthenticated }: LoginGateProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const checks = [
    { ok: password.length >= 10, label: 'En az 10 karakter' },
    { ok: /[A-ZÇĞİÖŞÜ]/.test(password), label: 'En az 1 büyük harf' },
    { ok: /[a-zçğıöşü]/.test(password), label: 'En az 1 küçük harf' },
    { ok: /[0-9]/.test(password), label: 'En az 1 rakam' },
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!initialized) {
      if (password !== confirmPassword) {
        setError('Girdiğin şifreler birbiriyle eşleşmiyor.');
        return;
      }
      if (!checks.every((c) => c.ok)) {
        setError('Lütfen tüm şifre güvenliği koşullarını sağla.');
        return;
      }
    }

    setLoading(true);
    try {
      const res = initialized
        ? await api.login({ email, password })
        : await api.authSetup({ name, email, password });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'İşlem başarısız oldu.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-bg text-ink flex items-center justify-center p-4">
      <div className="w-full max-w-[420px] space-y-4">
        <form
          onSubmit={handleSubmit}
          className="ledger-card p-6 sm:p-8 space-y-5 shadow-xl"
        >
          {/* Brand Header */}
          <div className="flex items-center justify-between pb-4 border-b border-border">
            <div className="flex items-center gap-3">
              <RotaLogo size={40} className="shrink-0" />
              <div>
                <div className="font-display font-bold text-xl leading-tight">RotaMail</div>
                <div className="kicker">
                  {initialized ? 'Güvenli Hesap Girişi' : 'İlk Kurulum · Yönetici Hesabı'}
                </div>
              </div>
            </div>
            <span className="font-mono text-[10.5px] px-2 py-0.5 rounded-full bg-success-soft text-success inline-flex items-center gap-1">
              <ShieldCheck size={12} /> JWT
            </span>
          </div>

          <p className="text-[13.5px] text-muted leading-relaxed">
            {initialized
              ? 'Kampanyalarını, alıcılarını ve SMTP ayarlarını yönetmek için yönetici hesabınla giriş yap.'
              : 'Yönetici hesabını oluştur. İlk hesap tanımlandıktan sonra dışarıdan yeni kayıt kalıcı olarak kapanır.'}
          </p>

          <div className="space-y-3.5">
            {!initialized && (
              <div>
                <label className="block kicker mb-1">Ad Soyad</label>
                <input
                  required
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Adın Soyadın"
                  className="field-input"
                />
              </div>
            )}

            <div>
              <label className="block kicker mb-1">E-posta Adresi</label>
              <input
                required
                type="email"
                autoFocus={initialized}
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="yonetici@sirketin.com"
                className="field-input font-mono text-[13.5px]"
              />
            </div>

            <div>
              <label className="block kicker mb-1">Şifre</label>
              <input
                required
                type="password"
                autoComplete={initialized ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••"
                className="field-input font-mono"
              />
            </div>

            {!initialized && (
              <>
                <div>
                  <label className="block kicker mb-1">Şifre Tekrar</label>
                  <input
                    required
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="••••••••••"
                    className="field-input font-mono"
                  />
                </div>

                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {checks.map((c) => (
                    <div
                      key={c.label}
                      className={`flex items-center gap-1.5 text-[11.5px] font-mono ${
                        c.ok ? 'text-success' : 'text-muted'
                      }`}
                    >
                      <Check size={12} className={c.ok ? 'opacity-100' : 'opacity-30'} />
                      <span>{c.label}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {error && (
            <div className="p-3 rounded-[7px] bg-danger-soft text-danger text-[13px] font-medium">
              {error}
            </div>
          )}

          <button type="submit" disabled={loading} className="btn-primary w-full py-2.5">
            {initialized ? <Lock size={15} /> : <UserPlus size={15} />}
            {loading
              ? 'İşleniyor...'
              : initialized
              ? 'Güvenli Giriş Yap'
              : 'Yönetici Hesabını Oluştur'}
          </button>
        </form>

        <div className="text-center font-mono text-[11px] text-muted px-2">
          HttpOnly JWT · Scrypt şifre koruması · AES-256-GCM SMTP kasası · Brute-force kilidi
        </div>
      </div>
    </div>
  );
}
