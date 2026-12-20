import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import {
  FORMATS,
  FormatId,
  FormatMeta,
  getCompatibleTargets,
  getFormatHint,
  getFormatTitle,
  getQuickPicks,
  searchFormats,
} from '../core/formats';
import { useI18n } from '../i18n';
import { FormatBadge } from './FormatBadge';

interface FormatComboboxProps {
  sourceExt?: string;
  candidates?: FormatMeta[];
  value: FormatId | '';
  onChange: (next: FormatId) => void;
  placeholder?: string;
  compact?: boolean;
  showQuickPicks?: boolean;
  ariaLabel?: string;
}

export const FormatCombobox: React.FC<FormatComboboxProps> = ({
  sourceExt,
  candidates,
  value,
  onChange,
  placeholder,
  compact = false,
  showQuickPicks = false,
  ariaLabel,
}) => {
  const { locale, t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const resolvedPlaceholder = placeholder ?? t('combobox.placeholder');
  const resolvedAriaLabel = ariaLabel ?? t('combobox.ariaLabel');

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const available = useMemo(() => {
    if (candidates) return candidates;
    return sourceExt ? getCompatibleTargets(sourceExt) : getCompatibleTargets('');
  }, [candidates, sourceExt]);

  const filtered = useMemo(() => searchFormats(query, available), [query, available]);

  const grouped = useMemo(() => {
    const docs = filtered.filter((f) => f.category === 'document');
    const imgs = filtered.filter((f) => f.category === 'image');
    return { docs, imgs };
  }, [filtered]);

  const flatFiltered = useMemo(
    () => [...grouped.docs, ...grouped.imgs],
    [grouped.docs, grouped.imgs],
  );

  const quickPickIds = useMemo(() => {
    if (!showQuickPicks || !sourceExt) return [];
    const availableSet = new Set(available.map((f) => f.id));
    return getQuickPicks(sourceExt).filter((id) => availableSet.has(id));
  }, [showQuickPicks, sourceExt, available]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, isOpen]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const selectedMeta = value ? FORMATS[value] : null;

  const commitSelection = (fmt: FormatId) => {
    onChange(fmt);
    setQuery('');
    setIsOpen(false);
    inputRef.current?.blur();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      setIsOpen(true);
      return;
    }

    if (e.key === 'Escape') {
      setIsOpen(false);
      setQuery('');
      inputRef.current?.blur();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatFiltered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatFiltered.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatFiltered.length > 0) {
        setActiveIndex((prev) => (prev - 1 + flatFiltered.length) % flatFiltered.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (flatFiltered.length > 0) {
        const picked = flatFiltered[Math.min(activeIndex, flatFiltered.length - 1)];
        if (picked) commitSelection(picked.id);
      }
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <div
        className={`surface-recessed flex items-center gap-2 rounded-xl transition-[border-color,box-shadow] duration-150 ${
          compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
        } ${
          isOpen
            ? 'border-[var(--accent-primary)] ring-2 ring-[rgba(224,109,59,0.22)]'
            : 'hover:border-[var(--border-strong)]'
        }`}
        onClick={() => {
          setIsOpen(true);
          inputRef.current?.focus();
        }}
      >
        {!isOpen && selectedMeta ? (
          <FormatBadge ext={selectedMeta.id} size={compact ? 'sm' : 'md'} />
        ) : (
          <Search
            className={`${compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} shrink-0 text-[var(--ink-muted)]`}
          />
        )}

        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={isOpen}
          aria-label={resolvedAriaLabel}
          value={
            isOpen
              ? query
              : selectedMeta
                ? compact
                  ? selectedMeta.label
                  : `${selectedMeta.label} — ${getFormatTitle(selectedMeta, locale)}`
                : ''
          }
          placeholder={
            selectedMeta && isOpen
              ? t('combobox.searchCurrent', { label: selectedMeta.label })
              : resolvedPlaceholder
          }
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!isOpen) setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          className={`w-full min-w-0 bg-transparent text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none ${
            compact ? 'text-xs font-medium' : 'text-sm'
          }`}
        />

        {isOpen && query && (
          <button
            type="button"
            aria-label={t('combobox.clearSearchAria')}
            onClick={(e) => {
              e.stopPropagation();
              setQuery('');
              inputRef.current?.focus();
            }}
            className="interactive-btn rounded-md p-0.5 text-[var(--ink-muted)] hover:bg-[rgba(243,239,230,0.08)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          aria-label={t('combobox.toggleListAria')}
          onClick={(e) => {
            e.stopPropagation();
            const next = !isOpen;
            setIsOpen(next);
            if (next) inputRef.current?.focus();
          }}
          className="interactive-btn rounded-md p-0.5 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        >
          <ChevronDown
            className={`h-4 w-4 transition-transform duration-200 ${
              isOpen ? 'rotate-180 text-[var(--accent-primary)]' : ''
            }`}
          />
        </button>
      </div>

      {/* Dropdown Popover */}
      {isOpen && (
        <div
          role="listbox"
          className="surface-floating absolute left-0 right-0 z-50 mt-2 max-h-72 min-w-[240px] overflow-y-auto rounded-2xl p-2"
        >
          {flatFiltered.length === 0 ? (
            <div className="px-3 py-5 text-center text-sm text-[var(--ink-muted)]">
              {t('combobox.noMatch')}
            </div>
          ) : (
            <div className="space-y-2">
              {grouped.docs.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[11px] font-semibold tracking-wider text-[var(--ink-muted)] uppercase">
                    {t('combobox.groupDocuments')}
                  </div>
                  <div className="space-y-0.5">
                    {grouped.docs.map((item) => {
                      const idx = flatFiltered.findIndex((f) => f.id === item.id);
                      const isActive = idx === activeIndex;
                      const isSelected = value === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={(e) => {
                            e.stopPropagation();
                            commitSelection(item.id);
                          }}
                          className={`interactive-btn flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left ${
                            isActive
                              ? 'bg-[rgba(224,109,59,0.14)] text-[var(--ink-primary)]'
                              : 'hover:bg-[rgba(243,239,230,0.06)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FormatBadge ext={item.id} size="sm" />
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium text-[var(--ink-primary)]">
                                {getFormatTitle(item, locale)}
                              </div>
                              <div className="truncate text-xs text-[var(--ink-muted)]">
                                {getFormatHint(item, locale)}
                              </div>
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {grouped.imgs.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[11px] font-semibold tracking-wider text-[var(--ink-muted)] uppercase">
                    {t('combobox.groupImages')}
                  </div>
                  <div className="space-y-0.5">
                    {grouped.imgs.map((item) => {
                      const idx = flatFiltered.findIndex((f) => f.id === item.id);
                      const isActive = idx === activeIndex;
                      const isSelected = value === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={(e) => {
                            e.stopPropagation();
                            commitSelection(item.id);
                          }}
                          className={`interactive-btn flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left ${
                            isActive
                              ? 'bg-[rgba(224,109,59,0.14)] text-[var(--ink-primary)]'
                              : 'hover:bg-[rgba(243,239,230,0.06)]'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FormatBadge ext={item.id} size="sm" />
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium text-[var(--ink-primary)]">
                                {getFormatTitle(item, locale)}
                              </div>
                              <div className="truncate text-xs text-[var(--ink-muted)]">
                                {getFormatHint(item, locale)}
                              </div>
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Optional Quick Picks */}
      {showQuickPicks && quickPickIds.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-[var(--ink-muted)]">{t('combobox.quickPicks')}</span>
          {quickPickIds.map((id) => {
            const active = value === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onChange(id)}
                className={`interactive-btn font-mono-tabular rounded-lg border px-2.5 py-1 text-xs font-medium ${
                  active
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                    : 'border-[var(--border-subtle)] bg-[rgba(243,239,230,0.03)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {FORMATS[id].label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
