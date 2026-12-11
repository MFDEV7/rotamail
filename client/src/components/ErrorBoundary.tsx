import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  scope?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Beklenmeyen bir arayüz hatası oluştu.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[RotaMail ErrorBoundary${this.props.scope ? `:${this.props.scope}` : ''}]`, error, info);
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[320px] flex items-center justify-center p-6">
          <div className="ledger-card max-w-lg w-full p-6 space-y-4 border-l-4 border-l-danger">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-[8px] bg-danger-soft text-danger shrink-0">
                <AlertTriangle size={20} />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="kicker text-danger">Ekran Kurtarma Koruması</div>
                <h2 className="text-lg font-bold text-ink">
                  {this.props.scope
                    ? `${this.props.scope} ekranında beklenmeyen bir hata yakalandı`
                    : 'Arayüzde beklenmeyen bir hata yakalandı'}
                </h2>
                <p className="text-[13px] text-muted leading-relaxed">
                  Uygulama beyaz ekrana düşmeden otomatik olarak durduruldu. Verilerin güvende;
                  aşağıdan ekranı hemen kurtarabilirsin.
                </p>
              </div>
            </div>

            {this.state.errorMessage && (
              <div className="p-3 rounded-[7px] bg-surface-subtle border border-border font-mono text-[11.5px] text-danger break-words">
                {this.state.errorMessage}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="button" onClick={this.handleRetry} className="btn-primary">
                <RotateCcw size={14} />
                Ekranı Kurtar
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="btn-secondary"
              >
                <RefreshCw size={14} />
                Sayfayı Yenile
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
