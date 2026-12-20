import React, { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';
import { Locale, TranslationKey, translations } from './translations';

export type { Locale, TranslationKey } from './translations';
export { translations } from './translations';

const STORAGE_KEY = 'formata.locale';
const listeners = new Set<() => void>();

function readStoredLocale(): Locale {
  if (typeof window === 'undefined') return 'ru';
  try {
    const storage = window.localStorage;
    if (storage && typeof storage.getItem === 'function') {
      const saved = storage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'ru') {
        return saved;
      }
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return 'ru';
}

let currentLocale: Locale = readStoredLocale();

function persistLocale(locale: Locale): void {
  if (typeof window === 'undefined') return;
  try {
    const storage = window.localStorage;
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(STORAGE_KEY, locale);
    }
  } catch {
    // Ignore storage write errors
  }
}

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    return key in params ? String(params[key]) : match;
  });
}

export function translate(
  key: TranslationKey,
  params?: Record<string, string | number>,
  locale: Locale = currentLocale,
): string {
  const dict = translations[locale] ?? translations.ru;
  const raw = dict[key] ?? translations.ru[key] ?? key;
  return interpolate(raw, params);
}

export const t = translate;

function syncDocumentMeta(locale: Locale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale;
  document.title = translate('app.documentTitle', undefined, locale);
}

export function getCurrentLocale(): Locale {
  return currentLocale;
}

export function setCurrentLocale(next: Locale): void {
  if (next !== 'ru' && next !== 'en') return;
  const changed = currentLocale !== next;
  currentLocale = next;
  persistLocale(next);
  syncDocumentMeta(next);
  if (changed) {
    for (const listener of listeners) {
      listener();
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const locale = useSyncExternalStore(subscribe, getCurrentLocale, () => 'ru' as Locale);

  useEffect(() => {
    syncDocumentMeta(locale);
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setCurrentLocale(next);
  }, []);

  const boundT = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(key, params, locale),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, setLocale, t: boundT }),
    [locale, setLocale, boundT],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  const storeLocale = useSyncExternalStore(subscribe, getCurrentLocale, () => 'ru' as Locale);

  const fallbackT = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translate(key, params, storeLocale),
    [storeLocale],
  );

  if (ctx) return ctx;
  return {
    locale: storeLocale,
    setLocale: setCurrentLocale,
    t: fallbackT,
  };
}
