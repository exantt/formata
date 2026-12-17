import React from 'react';
import { Download, Grid2X2, ShieldCheck } from 'lucide-react';

export type AppMode = 'simple' | 'detailed';

interface TopBarProps {
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
  onOpenFormats: () => void;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  mode,
  onModeChange,
  onOpenFormats,
  canInstallPwa = false,
  onInstallPwa,
}) => {
  return (
    <header
      className="relative z-20 w-full border-b border-[var(--border-subtle)] bg-[rgba(20,20,19,0.82)] backdrop-blur-md"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-sm">
            <svg viewBox="0 0 128 128" className="h-7 w-7" fill="none" aria-hidden="true">
              <path
                d="M28 34C28 29.5817 31.5817 26 36 26H66L78 38V74C78 78.4183 74.4183 82 70 82H36C31.5817 82 28 78.4183 28 74V34Z"
                fill="#0E0E0D"
                stroke="#D99B38"
                strokeWidth="5"
              />
              <path
                d="M50 54C50 49.5817 53.5817 46 58 46H88L100 58V94C100 98.4183 96.4183 102 92 102H58C53.5817 102 50 98.4183 50 94V54Z"
                fill="#1C1B19"
                stroke="#E06D3B"
                strokeWidth="5"
              />
              <path
                d="M65 76H85M85 76L78 69M85 76L78 83"
                stroke="#F3EFE6"
                strokeWidth="5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="font-display text-base font-semibold tracking-tight text-[var(--ink-primary)] sm:text-lg">
              Formata
            </span>
            <span
              className="hidden items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium sm:inline-flex"
              style={{
                color: 'var(--success)',
                backgroundColor: 'var(--success-soft)',
                borderColor: 'var(--success-border)',
              }}
              title="Все преобразования выполняются локально на вашем устройстве"
            >
              <ShieldCheck className="h-3 w-3" />
              Оффлайн
            </span>
          </div>
        </div>

        {/* Center Segmented Mode Switcher */}
        <nav
          aria-label="Режим интерфейса"
          className="surface-recessed order-3 flex w-full items-center rounded-xl p-1 sm:order-2 sm:w-auto"
        >
          <button
            type="button"
            onClick={() => onModeChange('simple')}
            aria-pressed={mode === 'simple'}
            className={`interactive-btn flex-1 rounded-lg px-4 py-1.5 text-sm font-medium sm:flex-initial ${
              mode === 'simple'
                ? 'bg-[var(--surface-floating)] text-[var(--ink-primary)] border border-[var(--border-strong)] shadow-sm'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
            }`}
          >
            Простой
          </button>
          <button
            type="button"
            onClick={() => onModeChange('detailed')}
            aria-pressed={mode === 'detailed'}
            className={`interactive-btn flex-1 rounded-lg px-4 py-1.5 text-sm font-medium sm:flex-initial ${
              mode === 'detailed'
                ? 'bg-[var(--surface-floating)] text-[var(--ink-primary)] border border-[var(--border-strong)] shadow-sm'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
            }`}
          >
            Подробный
          </button>
        </nav>

        {/* Right Formats Reference + PWA Install */}
        <div className="order-2 flex items-center gap-2 sm:order-3">
          {canInstallPwa && onInstallPwa && (
            <button
              type="button"
              onClick={onInstallPwa}
              className="interactive-btn btn-copper inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold sm:text-sm"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Установить</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenFormats}
            className="interactive-btn btn-secondary inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm font-medium"
          >
            <Grid2X2 className="h-4 w-4 text-[var(--accent-primary)]" />
            <span>Форматы</span>
          </button>
        </div>
      </div>
    </header>
  );
};
