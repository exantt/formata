import React from 'react';
import { Download, Grid2X2, ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n';

export type AppMode = 'simple' | 'detailed' | 'compress' | 'github';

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
  const { locale, setLocale, t } = useI18n();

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
              className="hidden items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium md:inline-flex"
              style={{
                color: 'var(--success)',
                backgroundColor: 'var(--success-soft)',
                borderColor: 'var(--success-border)',
              }}
              title={t('topBar.offlineTooltip')}
            >
              <ShieldCheck className="h-3 w-3" />
              {t('topBar.offline')}
            </span>
          </div>
        </div>

        {/* Center Segmented Mode Switcher */}
        <nav
          aria-label={t('topBar.modeSwitcherAria')}
          className="surface-recessed order-3 flex w-full items-center gap-0.5 rounded-xl p-1 sm:order-2 sm:w-auto"
        >
          <button
            type="button"
            onClick={() => onModeChange('simple')}
            aria-pressed={mode === 'simple'}
            className={`interactive-btn flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] font-medium sm:flex-initial sm:px-3.5 sm:text-sm ${
              mode === 'simple'
                ? 'bg-[var(--surface-floating)] text-[var(--ink-primary)] border border-[var(--border-strong)] shadow-sm'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
            }`}
          >
            {t('topBar.modeSimple')}
          </button>
          <button
            type="button"
            onClick={() => onModeChange('detailed')}
            aria-pressed={mode === 'detailed'}
            className={`interactive-btn flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] font-medium sm:flex-initial sm:px-3.5 sm:text-sm ${
              mode === 'detailed'
                ? 'bg-[var(--surface-floating)] text-[var(--ink-primary)] border border-[var(--border-strong)] shadow-sm'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
            }`}
          >
            {t('topBar.modeDetailed')}
          </button>
          <button
            type="button"
            onClick={() => onModeChange('compress')}
            aria-pressed={mode === 'compress'}
            className={`interactive-btn flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] font-medium sm:flex-initial sm:px-3.5 sm:text-sm ${
              mode === 'compress'
                ? 'bg-[var(--surface-floating)] text-[var(--ink-primary)] border border-[var(--border-strong)] shadow-sm'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
            }`}
          >
            {t('topBar.modeCompress')}
          </button>
          <button
            type="button"
            onClick={() => onModeChange('github')}
            aria-pressed={mode === 'github'}
            className={`interactive-btn inline-flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-[11px] font-medium sm:flex-initial sm:gap-1.5 sm:px-3.5 sm:text-sm ${
              mode === 'github'
                ? 'bg-[var(--surface-floating)] text-[var(--ink-primary)] border border-[var(--border-strong)] shadow-sm'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] border border-transparent'
            }`}
          >
            <svg
              viewBox="0 0 16 16"
              className={`h-3 w-3 shrink-0 sm:h-3.5 sm:w-3.5 ${
                mode === 'github' ? 'text-[var(--accent-primary)]' : 'text-current'
              }`}
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
            <span>{t('topBar.modeGithub')}</span>
          </button>
        </nav>

        {/* Right Controls: Language Switcher + PWA Install + Formats Reference */}
        <div className="order-2 flex items-center gap-2 sm:order-3">
          <div
            role="group"
            aria-label={t('topBar.languageSwitcherAria')}
            className="surface-recessed flex items-center gap-0.5 rounded-xl p-0.5"
          >
            {(['ru', 'en'] as const).map((lang) => {
              const active = locale === lang;
              return (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setLocale(lang)}
                  aria-pressed={active}
                  className={`interactive-btn font-mono-tabular rounded-[10px] px-2 py-1 text-[11px] font-medium uppercase sm:px-2.5 sm:text-xs ${
                    active
                      ? 'border border-[var(--border-strong)] bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-sm'
                      : 'border border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {lang.toUpperCase()}
                </button>
              );
            })}
          </div>

          {canInstallPwa && onInstallPwa && (
            <button
              type="button"
              onClick={onInstallPwa}
              className="interactive-btn btn-copper inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold sm:text-sm"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{t('topBar.install')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenFormats}
            className="interactive-btn btn-secondary inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-sm font-medium"
          >
            <Grid2X2 className="h-4 w-4 text-[var(--accent-primary)]" />
            <span>{t('topBar.formats')}</span>
          </button>
        </div>
      </div>
    </header>
  );
};
