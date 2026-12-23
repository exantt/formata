import { invoke } from '@tauri-apps/api/core';
import { PDFDocument, PageSizes } from 'pdf-lib';
import pdfMake from 'pdfmake/build/pdfmake';
import * as pdfFonts from 'pdfmake/build/vfs_fonts';
import htmlToPdfmake from 'html-to-pdfmake';
import { translate } from '../../i18n';
import { buildPrintableHtmlDocument } from './printStyles';
import {
  canUseVisualPdfRenderer,
  renderHtmlToVisualPdfBytes,
} from './visualPdfRenderer';

export interface PdfConversionOptions {
  pageSize: 'A4' | 'LETTER' | 'fit';
  orientation: 'portrait' | 'landscape';
  imageScale: number;
  imageQuality: number;
}

export interface PdfImageInput {
  bytes: Uint8Array;
  format: 'png' | 'jpeg';
  width: number;
  height: number;
}

let workerInitialized = false;
export async function getPdfJs() {
  const pdfjsLib = await import('pdfjs-dist');
  if (!workerInitialized) {
    if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
      const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
    }
    workerInitialized = true;
  }
  return pdfjsLib;
}

let vfsInitialized = false;
function ensurePdfMakeVfs() {
  if (vfsInitialized) return;
  const fontsAny = pdfFonts as unknown as Record<string, unknown>;
  const candidate =
    (fontsAny.pdfMake as { vfs?: Record<string, string> } | undefined)?.vfs ??
    (fontsAny.vfs as Record<string, string> | undefined) ??
    (fontsAny.default as { pdfMake?: { vfs?: Record<string, string> }; vfs?: Record<string, string> } | undefined)?.pdfMake?.vfs ??
    (fontsAny.default as { vfs?: Record<string, string> } | undefined)?.vfs ??
    (fontsAny['Roboto-Regular.ttf'] ? (fontsAny as Record<string, string>) : undefined);

  if (candidate) {
    (pdfMake as unknown as { vfs: Record<string, string> }).vfs = candidate;
    if (typeof (pdfMake as unknown as { addVirtualFileSystem?: (v: Record<string, string>) => void }).addVirtualFileSystem === 'function') {
      (pdfMake as unknown as { addVirtualFileSystem: (v: Record<string, string>) => void }).addVirtualFileSystem(candidate);
    }
  }
  vfsInitialized = true;
}

function sanitizeHtmlForPdfmake(rawHtml: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  if (!root) return '<p></p>';

  root.querySelectorAll('script, style, link, meta, iframe, object').forEach((el) => el.remove());

  root.querySelectorAll('[data-tex]').forEach((el) => {
    const tex = el.getAttribute('data-tex') ?? '';
    const code = doc.createElement('code');
    code.textContent = tex;
    el.replaceWith(code);
  });

  root.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') ?? '';
    if (!/^data:image\/(png|jpeg|jpg);base64,/i.test(src)) {
      img.remove();
    }
  });

  root.querySelectorAll('code').forEach((code) => {
    code.setAttribute('style', 'background: #EFECE6;');
  });

  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue) {
      node.nodeValue = node.nodeValue
        .replace(/→/g, '->')
        .replace(/←/g, '<-')
        .replace(/↔/g, '<->')
        .replace(/⇒/g, '=>')
        .replace(/≤/g, '<=')
        .replace(/≥/g, '>=')
        .replace(/≠/g, '!=')
        .replace(/≈/g, '~');
    }
    node = walker.nextNode();
  }

  const cleaned = root.innerHTML.trim();
  return cleaned || '<p> </p>';
}

export async function htmlToPdfBytes(
  html: string,
  options: Pick<PdfConversionOptions, 'pageSize' | 'orientation'>,
): Promise<Uint8Array> {
  const pageSize = options.pageSize === 'LETTER' ? 'LETTER' : 'A4';

  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const printableHtml = buildPrintableHtmlDocument(html);
      const buf = await invoke<ArrayBuffer>('render_html_to_pdf_native', {
        html: printableHtml,
        pageSize,
        orientation: options.orientation,
      });
      return new Uint8Array(buf);
    } catch {
      // Fall back to visual HTML->PDF renderer on Android or if WebView2 printing is unavailable
    }
  }

  if (canUseVisualPdfRenderer()) {
    try {
      return await renderHtmlToVisualPdfBytes(html, {
        pageSize,
        orientation: options.orientation,
      });
    } catch {
      // Fallback to pdfmake if visual rendering is unavailable or fails
    }
  }

  ensurePdfMakeVfs();
  const safeHtml = sanitizeHtmlForPdfmake(html);
  const convertedContent = htmlToPdfmake(safeHtml, {
    window: typeof window !== 'undefined' ? window : undefined,
    defaultStyles: {
      h1: { fontSize: 20, bold: true, marginBottom: 8, marginTop: 10 },
      h2: { fontSize: 16, bold: true, marginBottom: 6, marginTop: 8 },
      h3: { fontSize: 13, bold: true, marginBottom: 5, marginTop: 6 },
      p: { margin: [0, 3, 0, 6] },
      a: { color: '#9E4722', decoration: 'underline' },
      table: { marginBottom: 8 },
    },
  });

  const docDefinition = {
    pageSize,
    pageOrientation: options.orientation,
    pageMargins: [44, 48, 44, 48] as [number, number, number, number],
    defaultStyle: {
      font: 'Roboto',
      fontSize: 11,
      lineHeight: 1.38,
      color: '#1A1917',
    },
    content: Array.isArray(convertedContent) ? convertedContent : [convertedContent],
  };

  return new Promise<Uint8Array>((resolve, reject) => {
    try {
      const pdfDocGenerator = pdfMake.createPdf(docDefinition as never);
      pdfDocGenerator.getBuffer((buffer: Uint8Array) => {
        resolve(new Uint8Array(buffer));
      });
    } catch (err) {
      reject(err);
    }
  });
}

export async function imagesToPdfBytes(
  images: PdfImageInput[],
  options: Pick<PdfConversionOptions, 'pageSize' | 'orientation'>,
): Promise<Uint8Array> {
  if (images.length === 0) {
    throw new Error(translate('errors.noImagesForPdf'));
  }

  const pdfDoc = await PDFDocument.create();

  for (const item of images) {
    const embedded =
      item.format === 'jpeg'
        ? await pdfDoc.embedJpg(item.bytes)
        : await pdfDoc.embedPng(item.bytes);

    const imgW = embedded.width || item.width || 800;
    const imgH = embedded.height || item.height || 600;

    if (options.pageSize === 'fit') {
      const page = pdfDoc.addPage([imgW, imgH]);
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width: imgW,
        height: imgH,
      });
      continue;
    }

    const baseSize = options.pageSize === 'LETTER' ? PageSizes.Letter : PageSizes.A4;
    const [pageW, pageH] =
      options.orientation === 'landscape' ? [baseSize[1], baseSize[0]] : [baseSize[0], baseSize[1]];

    const margin = 28;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const scale = Math.min(availW / imgW, availH / imgH);
    const drawW = imgW * scale;
    const drawH = imgH * scale;
    const x = (pageW - drawW) / 2;
    const y = (pageH - drawH) / 2;

    const page = pdfDoc.addPage([pageW, pageH]);
    page.drawImage(embedded, { x, y, width: drawW, height: drawH });
  }

  const saved = await pdfDoc.save();
  return new Uint8Array(saved);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function pdfToHtmlAndText(
  bytes: Uint8Array,
): Promise<{ html: string; text: string }> {
  const pdfjsLib = await getPdfJs();
  const loadingTask = pdfjsLib.getDocument({
    data: bytes.slice(),
    useWorkerFetch: false,
  });
  const pdf = await loadingTask.promise;

  const htmlBlocks: string[] = [];
  const textPages: string[] = [];

  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();

    interface TextLine {
      y: number;
      maxHeight: number;
      parts: Array<{ x: number; str: string }>;
    }

    const lines: TextLine[] = [];
    for (const rawItem of content.items) {
      if (!('str' in rawItem)) continue;
      const item = rawItem as { str: string; transform: number[]; height?: number };
      const str = item.str;
      if (!str.trim()) continue;
      const x = item.transform[4] ?? 0;
      const y = item.transform[5] ?? 0;
      const h = Math.abs(item.height || item.transform[0] || 11);

      let line = lines.find((l) => Math.abs(l.y - y) < Math.max(3, h * 0.45));
      if (!line) {
        line = { y, maxHeight: h, parts: [] };
        lines.push(line);
      }
      line.maxHeight = Math.max(line.maxHeight, h);
      line.parts.push({ x, str });
    }

    lines.sort((a, b) => b.y - a.y);

    const heights = lines.map((l) => l.maxHeight).sort((a, b) => a - b);
    const medianH = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 11;

    const pageLines: string[] = [];
    let currentParagraph: string[] = [];
    let prevY: number | null = null;

    const flushParagraph = () => {
      if (currentParagraph.length > 0) {
        const joined = currentParagraph.join(' ').replace(/\s+/g, ' ').trim();
        if (joined) {
          htmlBlocks.push(`<p>${escapeHtml(joined)}</p>`);
          pageLines.push(joined);
        }
        currentParagraph = [];
      }
    };

    for (const line of lines) {
      line.parts.sort((a, b) => a.x - b.x);
      const lineText = line.parts
        .map((pt) => pt.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!lineText) continue;

      const gap = prevY !== null ? prevY - line.y : 0;
      const isHeading = line.maxHeight >= medianH * 1.28 && lineText.length < 140;

      if (isHeading) {
        flushParagraph();
        const tag = line.maxHeight >= medianH * 1.55 ? 'h1' : 'h2';
        htmlBlocks.push(`<${tag}>${escapeHtml(lineText)}</${tag}>`);
        pageLines.push(lineText);
      } else {
        if (prevY !== null && gap > line.maxHeight * 1.75) {
          flushParagraph();
        }
        currentParagraph.push(lineText);
      }
      prevY = line.y;
    }

    flushParagraph();
    textPages.push(pageLines.join('\n\n'));
  }

  return {
    html: htmlBlocks.length > 0 ? htmlBlocks.join('\n') : '<p></p>',
    text: textPages.filter(Boolean).join('\n\n---\n\n'),
  };
}

export async function pdfToImagePages(
  bytes: Uint8Array,
  targetExt: 'png' | 'jpg' | 'webp',
  scale = 2,
  quality = 88,
): Promise<Array<{ page: number; bytes: Uint8Array }>> {
  const pdfjsLib = await getPdfJs();
  const loadingTask = pdfjsLib.getDocument({
    data: bytes.slice(),
    useWorkerFetch: false,
  });
  const pdf = await loadingTask.promise;

  const mime =
    targetExt === 'jpg'
      ? 'image/jpeg'
      : targetExt === 'webp'
        ? 'image/webp'
        : 'image/png';
  const qNorm = Math.min(1, Math.max(0.1, quality / 100));

  const results: Array<{ page: number; bytes: Uint8Array }> = [];

  for (let p = 1; p <= pdf.numPages; p += 1) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error(translate('errors.pdfCanvasInitFailed'));
    }

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    }).promise;

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(translate('errors.pdfPageExportFailed')))),
        mime,
        qNorm,
      );
    });

    const buf = new Uint8Array(await blob.arrayBuffer());
    results.push({ page: p, bytes: buf });
  }

  return results;
}
