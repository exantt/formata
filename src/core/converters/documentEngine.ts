import mammoth from 'mammoth';
import TurndownService from 'turndown';
// @ts-expect-error turndown-plugin-gfm does not ship TypeScript types
import { gfm } from 'turndown-plugin-gfm';

import { getCurrentLocale, translate } from '../../i18n';
import { FormatId, normalizeExtension } from '../formats';
import { htmlToDocxBytes } from './htmlToDocx';
import { renderMarkdownWithMath } from './mathMarkdown';
import {
  htmlToPdfBytes,
  pdfToHtmlAndText,
  pdfToImagePages,
  PdfConversionOptions,
} from './pdfEngine';
import { DOCUMENT_RENDER_CSS } from './printStyles';
import { htmlToRtf, rtfToHtml } from './rtf';

export interface DocumentOutputItem {
  bytes: Uint8Array;
  ext: FormatId;
  suffix?: string;
}

export interface AssetInlineProgress {
  total: number;
  loaded: number;
  failed: number;
}

export interface AssetInlineOptions {
  includeRemote?: boolean;
  onProgress?: (progress: AssetInlineProgress) => void;
}

function textToHtml(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  return blocks
    .map((block) => {
      const escaped = block
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br />');
      return `<p>${escaped}</p>`;
    })
    .join('\n');
}

function htmlToPlainText(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '';

  const lines: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = node.textContent ?? '';
      if (t) lines.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();

    if (tag === 'br') {
      lines.push('\n');
      return;
    }
    if (tag === 'script' || tag === 'style') return;
    if (el.hasAttribute('data-tex')) {
      const tex = el.getAttribute('data-tex') ?? '';
      if (tex) lines.push(tex);
      if (el.classList.contains('formata-math-display')) lines.push('\n\n');
      return;
    }

    const isBlock = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'tr', 'pre', 'div'].includes(tag);
    if (tag === 'li') lines.push('• ');
    for (const child of Array.from(el.childNodes)) {
      walk(child);
      if (tag === 'tr') lines.push('\t');
    }
    if (isBlock) lines.push('\n\n');
  };

  walk(root);
  return lines
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function wrapStandaloneHtml(
  bodyHtml: string,
  title = translate('errors.documentDefaultTitle'),
): string {
  const trimmed = bodyHtml.trim();
  if (/<!doctype html>/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) {
    return trimmed;
  }
  const safeTitle = title.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const htmlLang = getCurrentLocale();
  return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    :root { color-scheme: light; }
    body {
      max-width: 780px;
      margin: 40px auto;
      padding: 0 24px;
      background: #faf8f5;
    }
    ${DOCUMENT_RENDER_CSS}
  </style>
</head>
<body>
<div class="formata-doc">
${trimmed}
</div>
</body>
</html>`;
}

function extractBodyHtml(rawHtml: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');
  return doc.body ? doc.body.innerHTML : rawHtml;
}

function htmlToMarkdown(html: string): string {
  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  turndown.use(gfm);
  return turndown.turndown(html);
}

function extractFirstSrcsetUrl(srcset: string): string {
  const firstEntry = srcset.split(',')[0]?.trim() ?? '';
  return firstEntry.split(/\s+/)[0]?.trim() ?? '';
}

function unwrapPictureElements(root: Element): boolean {
  let changed = false;
  const pictures = Array.from(root.querySelectorAll('picture'));
  for (const picture of pictures) {
    const img = picture.querySelector('img');
    if (!img) continue;

    let currentSrc = (img.getAttribute('src') ?? '').trim();
    if (!currentSrc) {
      const sources = Array.from(picture.querySelectorAll('source[srcset]'));
      const preferred =
        sources.find((s) => !/prefers-color-scheme:\s*dark/i.test(s.getAttribute('media') ?? '')) ??
        sources[0];
      if (preferred) {
        const candidateUrl = extractFirstSrcsetUrl(preferred.getAttribute('srcset') ?? '');
        if (candidateUrl) {
          img.setAttribute('src', candidateUrl);
          currentSrc = candidateUrl;
        }
      }
    }

    if (currentSrc) {
      picture.replaceWith(img);
      changed = true;
    }
  }
  return changed;
}

async function inlineImagesInHtml(
  html: string,
  resolveAsset: (assetRef: string) => Promise<string | null>,
  options?: AssetInlineOptions,
): Promise<string> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return html;

  let changed = unwrapPictureElements(root);
  const includeRemote = Boolean(options?.includeRemote);

  const imgs = Array.from(root.querySelectorAll('img[src]'));
  const targets: Array<{ img: Element; rawSrc: string }> = [];
  const uniqueSrcs: string[] = [];
  const seenSrcs = new Set<string>();

  for (const img of imgs) {
    const rawSrc = (img.getAttribute('src') ?? '').trim();
    if (!rawSrc || /^(data:|blob:)/i.test(rawSrc)) continue;
    if (!includeRemote && /^https?:/i.test(rawSrc)) continue;

    targets.push({ img, rawSrc });
    if (!seenSrcs.has(rawSrc)) {
      seenSrcs.add(rawSrc);
      uniqueSrcs.push(rawSrc);
    }
  }

  if (uniqueSrcs.length === 0) {
    return changed ? root.innerHTML : html;
  }

  const total = uniqueSrcs.length;
  let loaded = 0;
  let failed = 0;
  options?.onProgress?.({ total, loaded, failed });

  const cache = new Map<string, string | null>();
  const concurrency = Math.min(6, uniqueSrcs.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < uniqueSrcs.length) {
      const idx = cursor;
      cursor += 1;
      const rawSrc = uniqueSrcs[idx];
      let resolved: string | null = null;
      try {
        resolved = await resolveAsset(rawSrc);
      } catch {
        resolved = null;
      }
      cache.set(rawSrc, resolved);
      if (resolved) {
        loaded += 1;
      } else {
        failed += 1;
      }
      options?.onProgress?.({ total, loaded, failed });
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  for (const { img, rawSrc } of targets) {
    const resolved = cache.get(rawSrc);
    if (resolved) {
      img.setAttribute('src', resolved);
      img.removeAttribute('srcset');
      img.removeAttribute('loading');
      changed = true;
    }
  }

  return changed ? root.innerHTML : html;
}

export async function convertDocumentBytes(
  sourceBytes: Uint8Array,
  sourceExtRaw: string,
  targetExtRaw: string,
  sourceTitle: string,
  pdfOptions: PdfConversionOptions,
  resolveAsset?: (assetRef: string) => Promise<string | null>,
  assetOptions?: AssetInlineOptions,
): Promise<DocumentOutputItem[]> {
  const sourceExt = normalizeExtension(sourceExtRaw);
  const targetExt = normalizeExtension(targetExtRaw);

  if (!sourceExt || !targetExt) {
    throw new Error(
      translate('errors.unknownFormatPair', {
        source: sourceExtRaw,
        target: targetExtRaw,
      }),
    );
  }

  if (sourceExt === 'pdf' && (targetExt === 'png' || targetExt === 'jpg' || targetExt === 'webp')) {
    const pages = await pdfToImagePages(
      sourceBytes,
      targetExt,
      pdfOptions.imageScale,
      pdfOptions.imageQuality,
    );
    if (pages.length === 1) {
      return [{ bytes: pages[0].bytes, ext: targetExt }];
    }
    return pages.map((p) => ({
      bytes: p.bytes,
      ext: targetExt,
      suffix: `_page_${p.page}`,
    }));
  }

  let html = '';
  let plainTextFallback = '';

  switch (sourceExt) {
    case 'docx': {
      const arrayBuffer = sourceBytes.buffer.slice(
        sourceBytes.byteOffset,
        sourceBytes.byteOffset + sourceBytes.byteLength,
      );
      const mammothInput =
        typeof Buffer !== 'undefined'
          ? { arrayBuffer, buffer: Buffer.from(sourceBytes) }
          : { arrayBuffer };
      const res = await mammoth.convertToHtml(mammothInput as { arrayBuffer: ArrayBuffer });
      html = res.value || '<p></p>';
      break;
    }
    case 'md': {
      const mdText = new TextDecoder('utf-8').decode(sourceBytes);
      html = await renderMarkdownWithMath(mdText);
      if (resolveAsset) {
        html = await inlineImagesInHtml(html, resolveAsset, assetOptions);
      }
      plainTextFallback = mdText;
      break;
    }
    case 'html': {
      const raw = new TextDecoder('utf-8').decode(sourceBytes);
      html = extractBodyHtml(raw);
      if (resolveAsset) {
        html = await inlineImagesInHtml(html, resolveAsset, assetOptions);
      }
      break;
    }
    case 'txt': {
      const txt = new TextDecoder('utf-8').decode(sourceBytes);
      plainTextFallback = txt;
      html = textToHtml(txt);
      break;
    }
    case 'rtf': {
      html = rtfToHtml(sourceBytes);
      break;
    }
    case 'pdf': {
      const extracted = await pdfToHtmlAndText(sourceBytes);
      html = extracted.html;
      plainTextFallback = extracted.text;
      break;
    }
    default:
      throw new Error(
        translate('errors.unsupportedDocSource', { format: sourceExt.toUpperCase() }),
      );
  }

  const encoder = new TextEncoder();

  switch (targetExt) {
    case 'pdf': {
      const pdfBytes = await htmlToPdfBytes(html, {
        pageSize: pdfOptions.pageSize === 'fit' ? 'A4' : pdfOptions.pageSize,
        orientation: pdfOptions.orientation,
      });
      return [{ bytes: pdfBytes, ext: 'pdf' }];
    }
    case 'docx': {
      const docxBytes = await htmlToDocxBytes(html);
      return [{ bytes: docxBytes, ext: 'docx' }];
    }
    case 'md': {
      const md = htmlToMarkdown(html);
      return [{ bytes: encoder.encode(md), ext: 'md' }];
    }
    case 'html': {
      const standalone = wrapStandaloneHtml(html, sourceTitle);
      return [{ bytes: encoder.encode(standalone), ext: 'html' }];
    }
    case 'txt': {
      const txt =
        sourceExt === 'txt' ? plainTextFallback : htmlToPlainText(html) || plainTextFallback;
      return [{ bytes: encoder.encode(txt), ext: 'txt' }];
    }
    case 'rtf': {
      const rtf = htmlToRtf(html);
      return [{ bytes: encoder.encode(rtf), ext: 'rtf' }];
    }
    default:
      throw new Error(
        translate('errors.unsupportedDocTarget', { format: targetExt.toUpperCase() }),
      );
  }
}
