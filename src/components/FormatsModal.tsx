import React, { useEffect } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { ALL_FORMATS, getCompatibleTargets, getFormatTitle } from '../core/formats';
import { useI18n } from '../i18n';
import { FormatBadge } from './FormatBadge';

interface FormatsModalProps {
  open: boolean;
  onClose: () => void;
}

export const FormatsModal: React.FC<FormatsModalProps> = ({ open, onClose }) => {
  const { locale, t } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const docs = ALL_FORMATS.filter((f) => f.category === 'document');
  const imgs = ALL_FORMATS.filter((f) => f.category === 'image');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('formatsModal.dialogAria')}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="surface-floating max-h-[86vh] w-full max-w-3xl overflow-y-auto rounded-3xl p-5 sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-[var(--ink-primary)] sm:text-xl">
              {t('formatsModal.title')}
            </h2>
            <p className="mt-1 text-xs text-[var(--ink-secondary)] sm:text-sm">
              {t('formatsModal.subtitle')}
            </p>
          </div>

          <button
            type="button"
            aria-label={t('formatsModal.closeAria')}
            onClick={onClose}
            className="interactive-btn btn-secondary rounded-xl p-2 text-[var(--ink-secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-6">
          <div>
            <h3 className="mb-3 text-xs font-semibold tracking-wider text-[var(--doc-accent)] uppercase">
              {t('formatsModal.documentsSection')}
            </h3>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {docs.map((src) => {
                const targets = getCompatibleTargets(src.id);
                return (
                  <div
                    key={src.id}
                    className="surface-recessed rounded-2xl p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FormatBadge ext={src.id} size="sm" />
                        <span className="text-sm font-medium text-[var(--ink-primary)]">
                          {getFormatTitle(src, locale)}
                        </span>
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                      {targets.map((tItem) => (
                        <span
                          key={tItem.id}
                          className="font-mono-tabular rounded border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)]"
                        >
                          {tItem.label}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <h3 className="mb-3 text-xs font-semibold tracking-wider text-[var(--img-accent)] uppercase">
              {t('formatsModal.imagesSection')}
            </h3>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {imgs.map((src) => {
                const targets = getCompatibleTargets(src.id);
                return (
                  <div
                    key={src.id}
                    className="surface-recessed rounded-2xl p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FormatBadge ext={src.id} size="sm" />
                        <span className="text-sm font-medium text-[var(--ink-primary)]">
                          {getFormatTitle(src, locale)}
                        </span>
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <ArrowRight className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                      {targets.map((tItem) => (
                        <span
                          key={tItem.id}
                          className="font-mono-tabular rounded border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)]"
                        >
                          {tItem.label}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="surface-recessed rounded-2xl p-4">
            <h3 className="text-xs font-semibold tracking-wider text-[var(--accent-primary)] uppercase">
              {t('formatsModal.pwaTitle')}
            </h3>
            <ul className="mt-2 space-y-1.5 text-xs text-[var(--ink-secondary)]">
              <li>
                <strong className="text-[var(--ink-primary)]">
                  {t('formatsModal.pwaIosLabel')}
                </strong>{' '}
                {t('formatsModal.pwaIosText')}
              </li>
              <li>
                <strong className="text-[var(--ink-primary)]">
                  {t('formatsModal.pwaAndroidLabel')}
                </strong>{' '}
                {t('formatsModal.pwaAndroidText')}
              </li>
              <li>
                <strong className="text-[var(--ink-primary)]">
                  {t('formatsModal.pwaDesktopLabel')}
                </strong>{' '}
                {t('formatsModal.pwaDesktopText')}
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
