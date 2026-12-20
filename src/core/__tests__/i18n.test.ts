import { afterEach, describe, expect, it } from 'vitest';
import {
  FORMATS,
  formatBytes,
  getFormatHint,
  getFormatTitle,
  OUTPUT_FORMATS,
  searchFormats,
} from '../formats';
import { parseGithubFileUrl } from '../github';
import {
  getCurrentLocale,
  setCurrentLocale,
  translate,
  translations,
} from '../../i18n';

afterEach(() => {
  setCurrentLocale('ru');
});

describe('i18n localization & persistence', () => {
  it('maintains identical non-empty keys across ru and en dictionaries', () => {
    const ruKeys = Object.keys(translations.ru).sort();
    const enKeys = Object.keys(translations.en).sort();
    expect(enKeys).toEqual(ruKeys);

    for (const key of ruKeys) {
      const k = key as keyof typeof translations.ru;
      expect(translations.ru[k].trim().length).toBeGreaterThan(0);
      expect(translations.en[k].trim().length).toBeGreaterThan(0);
    }
  });

  it('interpolates parameters in both Russian and English', () => {
    expect(translate('simple.doneSingle', { name: 'report.pdf' }, 'ru')).toBe(
      'Готово: report.pdf',
    );
    expect(translate('simple.doneSingle', { name: 'report.pdf' }, 'en')).toBe(
      'Done: report.pdf',
    );
    expect(translate('detailed.progressDone', { done: 2, total: 5 }, 'en')).toBe(
      'Done 2 of 5',
    );
  });

  it('updates locale, document metadata, formatBytes, and core errors when switching to en', () => {
    expect(getCurrentLocale()).toBe('ru');
    expect(formatBytes(2048)).toBe('2.0 КБ');

    setCurrentLocale('en');
    expect(getCurrentLocale()).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('Formata — Offline File Converter');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.00 MB');

    expect(getFormatTitle(FORMATS.docx, 'en')).toBe('Word Document');
    expect(getFormatHint(FORMATS.png, 'en')).toBe('Lossless with transparency');

    expect(() => parseGithubFileUrl('')).toThrow('Paste a link to a file from a GitHub repository');
    expect(() => parseGithubFileUrl('https://github.com/owner/repo')).toThrow(
      'repository or folder',
    );

    setCurrentLocale('ru');
    expect(document.documentElement.lang).toBe('ru');
    expect(document.title).toBe('Formata — Автономный конвертер файлов');
    expect(() => parseGithubFileUrl('')).toThrow('Вставьте ссылку на файл из GitHub-репозитория');
  });

  it('matches both Russian and English format queries in searchFormats', () => {
    expect(searchFormats('word', OUTPUT_FORMATS)[0]?.id).toBe('docx');
    expect(searchFormats('photo', OUTPUT_FORMATS)[0]?.id).toBe('jpg');
    expect(searchFormats('icon', OUTPUT_FORMATS)[0]?.id).toBe('ico');
    expect(searchFormats('ворд', OUTPUT_FORMATS)[0]?.id).toBe('docx');
    expect(searchFormats('пдф', OUTPUT_FORMATS)[0]?.id).toBe('pdf');
  });
});
