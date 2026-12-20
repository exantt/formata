import { getCurrentLocale, Locale, translate } from '../i18n';

export type FormatCategory = 'document' | 'image';

export type FormatId =
  | 'docx'
  | 'pdf'
  | 'md'
  | 'html'
  | 'txt'
  | 'rtf'
  | 'jpg'
  | 'png'
  | 'webp'
  | 'bmp'
  | 'ico'
  | 'svg';

export interface FormatMeta {
  id: FormatId;
  label: string;
  category: FormatCategory;
  titleRu: string;
  titleEn: string;
  hintRu: string;
  hintEn: string;
  canInput: boolean;
  canOutput: boolean;
  aliases: string[];
}

export const FORMATS: Record<FormatId, FormatMeta> = {
  docx: {
    id: 'docx',
    label: 'DOCX',
    category: 'document',
    titleRu: 'Документ Word',
    titleEn: 'Word Document',
    hintRu: 'Microsoft Word / LibreOffice',
    hintEn: 'Microsoft Word / LibreOffice',
    canInput: true,
    canOutput: true,
    aliases: ['word', 'ворд', 'док', 'докс', 'документ', 'doc', 'document'],
  },
  pdf: {
    id: 'pdf',
    label: 'PDF',
    category: 'document',
    titleRu: 'PDF-документ',
    titleEn: 'PDF Document',
    hintRu: 'Печать, просмотр и обмен',
    hintEn: 'Print, preview & sharing',
    canInput: true,
    canOutput: true,
    aliases: ['пдф', 'адоб', 'печать', 'книга', 'print', 'book', 'adobe'],
  },
  md: {
    id: 'md',
    label: 'MD',
    category: 'document',
    titleRu: 'Markdown',
    titleEn: 'Markdown',
    hintRu: 'Разметка текста и таблиц',
    hintEn: 'Text & table markup',
    canInput: true,
    canOutput: true,
    aliases: ['markdown', 'маркдаун', 'разметка', 'мд', 'markup'],
  },
  html: {
    id: 'html',
    label: 'HTML',
    category: 'document',
    titleRu: 'Веб-страница HTML',
    titleEn: 'HTML Web Page',
    hintRu: 'Автономный HTML-документ',
    hintEn: 'Standalone HTML document',
    canInput: true,
    canOutput: true,
    aliases: ['htm', 'веб', 'страница', 'хтмл', 'сайт', 'web', 'webpage', 'site'],
  },
  txt: {
    id: 'txt',
    label: 'TXT',
    category: 'document',
    titleRu: 'Обычный текст',
    titleEn: 'Plain Text',
    hintRu: 'Чистый текст UTF-8',
    hintEn: 'UTF-8 plain text',
    canInput: true,
    canOutput: true,
    aliases: ['text', 'plain', 'текст', 'блокнот', 'тхт', 'notepad'],
  },
  rtf: {
    id: 'rtf',
    label: 'RTF',
    category: 'document',
    titleRu: 'Форматированный текст RTF',
    titleEn: 'Rich Text Format (RTF)',
    hintRu: 'Rich Text / WordPad',
    hintEn: 'Rich Text / WordPad',
    canInput: true,
    canOutput: true,
    aliases: ['ртф', 'wordpad', 'rich', 'rich text'],
  },
  jpg: {
    id: 'jpg',
    label: 'JPG',
    category: 'image',
    titleRu: 'Изображение JPEG',
    titleEn: 'JPEG Image',
    hintRu: 'Сжатое фото без прозрачности',
    hintEn: 'Compressed photo without alpha',
    canInput: true,
    canOutput: true,
    aliases: ['jpeg', 'жпег', 'джейпег', 'фото', 'картинка', 'photo', 'picture', 'image'],
  },
  png: {
    id: 'png',
    label: 'PNG',
    category: 'image',
    titleRu: 'Изображение PNG',
    titleEn: 'PNG Image',
    hintRu: 'Без потерь с прозрачностью',
    hintEn: 'Lossless with transparency',
    canInput: true,
    canOutput: true,
    aliases: ['пнг', 'прозрачный', 'скриншот', 'transparent', 'screenshot', 'image'],
  },
  webp: {
    id: 'webp',
    label: 'WEBP',
    category: 'image',
    titleRu: 'Изображение WebP',
    titleEn: 'WebP Image',
    hintRu: 'Современный компактный формат',
    hintEn: 'Modern compact web format',
    canInput: true,
    canOutput: true,
    aliases: ['вебп', 'вебпи', 'google', 'image'],
  },
  bmp: {
    id: 'bmp',
    label: 'BMP',
    category: 'image',
    titleRu: 'Растровый BMP',
    titleEn: 'BMP Bitmap',
    hintRu: 'Несжатый Windows Bitmap',
    hintEn: 'Uncompressed Windows Bitmap',
    canInput: true,
    canOutput: true,
    aliases: ['бмп', 'bitmap', 'битмап', 'raster'],
  },
  ico: {
    id: 'ico',
    label: 'ICO',
    category: 'image',
    titleRu: 'Значок Windows ICO',
    titleEn: 'Windows Icon (ICO)',
    hintRu: 'Иконка до 256×256 px',
    hintEn: 'Icon up to 256×256 px',
    canInput: true,
    canOutput: true,
    aliases: ['иконка', 'значок', 'favicon', 'фавикон', 'ико', 'icon'],
  },
  svg: {
    id: 'svg',
    label: 'SVG',
    category: 'image',
    titleRu: 'Векторная графика SVG',
    titleEn: 'SVG Vector Graphics',
    hintRu: 'Только как исходный формат',
    hintEn: 'Input format only',
    canInput: true,
    canOutput: false,
    aliases: ['свг', 'вектор', 'vector'],
  },
};

export function getFormatTitle(meta: FormatMeta, locale: Locale = getCurrentLocale()): string {
  return locale === 'en' ? meta.titleEn : meta.titleRu;
}

export function getFormatHint(meta: FormatMeta, locale: Locale = getCurrentLocale()): string {
  return locale === 'en' ? meta.hintEn : meta.hintRu;
}

export const ALL_FORMATS: FormatMeta[] = Object.values(FORMATS);
export const OUTPUT_FORMATS: FormatMeta[] = ALL_FORMATS.filter((f) => f.canOutput);

const DOC_TEXT_OUTPUTS: FormatId[] = ['pdf', 'docx', 'md', 'html', 'txt', 'rtf'];
const PDF_OUTPUTS: FormatId[] = ['docx', 'txt', 'md', 'html', 'png', 'jpg', 'webp'];
const IMAGE_OUTPUTS: FormatId[] = ['pdf', 'png', 'jpg', 'webp', 'bmp', 'ico'];

export function normalizeExtension(ext: string): FormatId | null {
  const clean = ext.trim().replace(/^\./, '').toLowerCase();
  if (!clean) return null;
  if (clean === 'jpeg') return 'jpg';
  if (clean === 'markdown') return 'md';
  if (clean === 'htm') return 'html';
  if (clean in FORMATS) return clean as FormatId;
  return null;
}

export function getExtensionFromName(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0 || idx === fileName.length - 1) return '';
  return fileName.slice(idx + 1).toLowerCase();
}

export function isImageFormat(fmt: FormatId | null): boolean {
  if (!fmt) return false;
  return FORMATS[fmt].category === 'image';
}

export function getCompatibleTargets(sourceExt: string): FormatMeta[] {
  const norm = normalizeExtension(sourceExt);
  if (!norm) {
    return OUTPUT_FORMATS;
  }

  let ids: FormatId[];
  if (norm === 'pdf') {
    ids = PDF_OUTPUTS;
  } else if (FORMATS[norm].category === 'document') {
    ids = DOC_TEXT_OUTPUTS.filter((id) => id !== norm);
  } else {
    ids = IMAGE_OUTPUTS.filter((id) => id !== norm);
  }

  return ids.map((id) => FORMATS[id]);
}

export function getDefaultTargetForSource(sourceExt: string): FormatId {
  const norm = normalizeExtension(sourceExt);
  switch (norm) {
    case 'docx':
    case 'md':
    case 'html':
    case 'txt':
    case 'rtf':
    case 'jpg':
      return 'pdf';
    case 'pdf':
      return 'docx';
    case 'svg':
    case 'webp':
    case 'bmp':
    case 'ico':
      return 'png';
    case 'png':
      return 'jpg';
    default:
      return 'pdf';
  }
}

export function getQuickPicks(sourceExt: string): FormatId[] {
  const norm = normalizeExtension(sourceExt);
  switch (norm) {
    case 'docx':
      return ['pdf', 'md', 'html', 'txt', 'rtf'];
    case 'md':
      return ['docx', 'pdf', 'html', 'txt'];
    case 'html':
      return ['pdf', 'docx', 'md', 'txt'];
    case 'txt':
      return ['pdf', 'docx', 'md', 'rtf'];
    case 'rtf':
      return ['docx', 'pdf', 'md', 'txt'];
    case 'pdf':
      return ['docx', 'txt', 'md', 'png', 'jpg'];
    case 'jpg':
      return ['pdf', 'png', 'webp', 'bmp', 'ico'];
    case 'png':
      return ['pdf', 'jpg', 'webp', 'ico', 'bmp'];
    case 'svg':
      return ['png', 'pdf', 'jpg', 'webp', 'ico'];
    case 'webp':
    case 'bmp':
    case 'ico':
      return ['png', 'jpg', 'pdf', 'webp'].filter((x) => x !== norm) as FormatId[];
    default:
      return ['pdf', 'docx', 'png', 'jpg'];
  }
}

export function searchFormats(query: string, candidates: FormatMeta[]): FormatMeta[] {
  const q = query.trim().replace(/^\./, '').toLowerCase();
  if (!q) return candidates;

  const scored: Array<{ meta: FormatMeta; score: number }> = [];
  for (const meta of candidates) {
    const id = meta.id.toLowerCase();
    const label = meta.label.toLowerCase();
    const titleRu = meta.titleRu.toLowerCase();
    const titleEn = meta.titleEn.toLowerCase();
    const aliases = meta.aliases.map((a) => a.toLowerCase());

    let score = 0;
    if (id === q || label === q) {
      score = 100;
    } else if (aliases.includes(q)) {
      score = 90;
    } else if (id.startsWith(q)) {
      score = 80;
    } else if (aliases.some((a) => a.startsWith(q))) {
      score = 70;
    } else if (
      id.includes(q) ||
      titleRu.includes(q) ||
      titleEn.includes(q) ||
      aliases.some((a) => a.includes(q))
    ) {
      score = 50;
    }

    if (score > 0) {
      scored.push({ meta, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((item) => item.meta);
}

export function formatBytes(bytes: number, locale: Locale = getCurrentLocale()): string {
  const unitB = translate('units.bytes', undefined, locale);
  const unitKb = translate('units.kb', undefined, locale);
  const unitMb = translate('units.mb', undefined, locale);
  if (!Number.isFinite(bytes) || bytes <= 0) return `0 ${unitB}`;
  if (bytes < 1024) return `${bytes} ${unitB}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ${unitKb}`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} ${unitMb}`;
}
