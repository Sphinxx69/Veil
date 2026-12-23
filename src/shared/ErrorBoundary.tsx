import { Component, type ErrorInfo, type ReactNode } from 'react';
import { resetCorruptedSettingsPreservingRules } from './storage';

interface ErrorBoundaryProps {
  children: ReactNode;
  compact?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  resetting: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
    resetting: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      message: error?.message || 'Unexpected interface error.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn('[Veil UI] Boundary caught error:', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleResetConfig = async () => {
    this.setState({ resetting: true });
    try {
      await resetCorruptedSettingsPreservingRules();
    } finally {
      window.location.reload();
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className={`flex flex-col items-center justify-center bg-[#090A0C] text-[#F2F4F7] ${
          this.props.compact ? 'h-[560px] w-[380px] p-6' : 'min-h-screen w-full p-8'
        }`}
      >
        <div className="w-full max-w-md rounded-xl border border-white/[0.08] bg-[#111317] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
          <div className="font-mono text-[10px] tracking-[0.12em] text-[#F59E0B]">
            UI RECOVERY MODE
          </div>
          <h1 className="mt-2 text-[16px] font-semibold text-[#F2F4F7]">
            Interface encountered a runtime error
          </h1>
          <p className="mt-2 break-words rounded-md border border-white/[0.05] bg-[#0C0D10] p-3 font-mono text-[11px] text-[#7E8694]">
            {this.state.message}
          </p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={this.handleReload}
              className="h-9 flex-1 rounded-md border border-white/[0.12] bg-[#181B22] font-mono text-[11px] text-[#F2F4F7] transition-colors hover:bg-[#20242D]"
            >
              Reload Interface
            </button>
            <button
              type="button"
              disabled={this.state.resetting}
              onClick={() => void this.handleResetConfig()}
              className="h-9 flex-1 rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/10 font-mono text-[11px] text-[#F59E0B] transition-colors hover:bg-[#F59E0B]/20 disabled:opacity-50"
            >
              {this.state.resetting ? 'Resetting...' : 'Reset Corrupted Config'}
            </button>
          </div>
          <div className="mt-3 font-mono text-[10px] text-[#4E5563]">
            Custom site rules and whitelist are preserved during reset.
          </div>
        </div>
      </div>
    );
  }
}
