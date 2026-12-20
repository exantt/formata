import { PDFArray, PDFDocument, PDFName, PDFPage, PDFString } from 'pdf-lib';
import { translate } from '../../i18n';
import { DOCUMENT_RENDER_CSS } from './printStyles';

export interface PdfLinkAnnotation {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function attachPdfLinkAnnotations(
  pdfDoc: PDFDocument,
  pdfPage: PDFPage,
  links: PdfLinkAnnotation[],
): void {
  if (links.length === 0) return;
  const annots =
    pdfPage.node.lookupMaybe(PDFName.of('Annots'), PDFArray) ?? pdfDoc.context.obj([]);

  for (const link of links) {
    if (!link.url || link.width <= 0 || link.height <= 0) continue;
    const annotDict = pdfDoc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [link.x, link.y, link.x + link.width, link.y + link.height],
      Border: [0, 0, 0],
      A: {
        Type: 'Action',
        S: 'URI',
        URI: PDFString.of(link.url),
      },
    });
    const ref = pdfDoc.context.register(annotDict);
    annots.push(ref);
  }

  pdfPage.node.set(PDFName.of('Annots'), annots);
}

export interface VisualPdfOptions {
  pageSize: 'A4' | 'LETTER';
  orientation: 'portrait' | 'landscape';
}

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4']);
const PAGE_DIMENSIONS = {
  A4: { pxW: 794, pxH: 1123, ptW: 595.28, ptH: 841.89 },
  LETTER: { pxW: 816, pxH: 1056, ptW: 612, ptH: 792 },
} as const;

export function canUseVisualPdfRenderer(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof XMLSerializer !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    !/jsdom/i.test(navigator.userAgent)
  );
}

function stripIllegalXmlChars(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function sanitizeDomForVisualPdf(rawHtml: string): DocumentFragment {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(`<div class="formata-doc">${rawHtml}</div>`, 'text/html');
  const root = parsed.body.firstElementChild;
  const fragment = document.createDocumentFragment();
  if (!root) return fragment;

  root
    .querySelectorAll('script, style, link, meta, iframe, object, embed, video, audio')
    .forEach((el) => el.remove());

  root.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim();
    if (!/^data:image\//i.test(src)) {
      img.remove();
    }
  });

  // Clean XML-illegal control characters in text nodes
  const walker = parsed.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue) {
      node.nodeValue = stripIllegalXmlChars(node.nodeValue);
    }
    node = walker.nextNode();
  }

  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE && !(child.textContent ?? '').trim()) {
      continue;
    }
    fragment.appendChild(document.importNode(child, true));
  }
  return fragment;
}

function splitListIntoPages(
  listEl: HTMLUListElement | HTMLOListElement,
  pageBox: HTMLElement,
  contentH: number,
  startNewPage: () => HTMLElement,
): HTMLElement {
  let activeBox = pageBox;
  const items = Array.from(listEl.children).filter(
    (c): c is HTMLLIElement => c.tagName.toLowerCase() === 'li',
  );
  if (items.length === 0) {
    activeBox.appendChild(listEl);
    return activeBox;
  }

  const isOrdered = listEl.tagName.toLowerCase() === 'ol';
  const baseStartAttr = isOrdered ? Number.parseInt(listEl.getAttribute('start') ?? '1', 10) : 1;
  const baseStart = Number.isFinite(baseStartAttr) ? baseStartAttr : 1;

  const makeListShell = (startNum: number): HTMLElement => {
    const clone = listEl.cloneNode(false) as HTMLElement;
    if (isOrdered && startNum !== 1) {
      clone.setAttribute('start', String(startNum));
    }
    return clone;
  };

  let currentList = makeListShell(baseStart);
  activeBox.appendChild(currentList);

  items.forEach((li, idx) => {
    currentList.appendChild(li);
    if (activeBox.scrollHeight > contentH) {
      const hadPreviousItems = currentList.children.length > 1 || activeBox.children.length > 1;
      if (hadPreviousItems) {
        currentList.removeChild(li);
        if (currentList.children.length === 0) {
          activeBox.removeChild(currentList);
        }
        activeBox = startNewPage();
        currentList = makeListShell(baseStart + idx);
        activeBox.appendChild(currentList);
        currentList.appendChild(li);
      }
    }
  });

  return activeBox;
}

function splitTableIntoPages(
  tableEl: HTMLTableElement,
  pageBox: HTMLElement,
  contentH: number,
  startNewPage: () => HTMLElement,
): HTMLElement {
  let activeBox = pageBox;
  const thead = tableEl.querySelector('thead');
  const allRows = Array.from(tableEl.querySelectorAll('tr')).filter(
    (tr) => !thead || !thead.contains(tr),
  );
  if (allRows.length === 0) {
    activeBox.appendChild(tableEl);
    return activeBox;
  }

  const makeTableShell = (): { table: HTMLTableElement; tbody: HTMLTableSectionElement } => {
    const shell = tableEl.cloneNode(false) as HTMLTableElement;
    if (thead) {
      shell.appendChild(thead.cloneNode(true));
    }
    const tbody = document.createElement('tbody');
    shell.appendChild(tbody);
    return { table: shell, tbody };
  };

  let current = makeTableShell();
  activeBox.appendChild(current.table);

  for (const row of allRows) {
    current.tbody.appendChild(row);
    if (activeBox.scrollHeight > contentH) {
      const hadPrevious = current.tbody.children.length > 1 || activeBox.children.length > 1;
      if (hadPrevious) {
        current.tbody.removeChild(row);
        if (current.tbody.children.length === 0) {
          activeBox.removeChild(current.table);
        }
        activeBox = startNewPage();
        current = makeTableShell();
        activeBox.appendChild(current.table);
        current.tbody.appendChild(row);
      }
    }
  }

  return activeBox;
}

async function svgMarkupToPngBytes(
  svgMarkup: string,
  pageW: number,
  pageH: number,
  scale = 2,
): Promise<Uint8Array> {
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(translate('errors.pdfSvgRenderFailed')));
    el.src = dataUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(pageW * scale);
  canvas.height = Math.round(pageH * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(translate('errors.pdfCanvasUnavailable'));
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(scale, scale);
  ctx.drawImage(img, 0, 0, pageW, pageH);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(translate('errors.pdfPngSaveFailed')))),
      'image/png',
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

export async function renderHtmlToVisualPdfBytes(
  html: string,
  options: VisualPdfOptions,
): Promise<Uint8Array> {
  const base = PAGE_DIMENSIONS[options.pageSize] ?? PAGE_DIMENSIONS.A4;
  const isLandscape = options.orientation === 'landscape';
  const pageW = isLandscape ? base.pxH : base.pxW;
  const pageH = isLandscape ? base.pxW : base.pxH;
  const pagePtW = isLandscape ? base.ptH : base.ptW;
  const pagePtH = isLandscape ? base.ptW : base.ptH;

  const margin = 48;
  const footerReserve = 24;
  const contentW = pageW - margin * 2;
  const contentH = pageH - margin * 2 - footerReserve;

  if (document.fonts && document.fonts.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Ignore font-readiness rejections
    }
  }

  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.left = '-20000px';
  host.style.top = '0';
  host.style.width = `${pageW}px`;
  host.style.background = '#ffffff';
  host.style.pointerEvents = 'none';
  host.style.visibility = 'hidden';

  const styleEl = document.createElement('style');
  const maxImgH = Math.max(200, contentH - 24);
  const scopedCss = `${DOCUMENT_RENDER_CSS}\n.formata-doc img { max-height: ${maxImgH}px; width: auto; max-width: 100%; object-fit: contain; }`;
  styleEl.textContent = scopedCss;
  host.appendChild(styleEl);

  document.body.appendChild(host);

  try {
    const fragment = sanitizeDomForVisualPdf(html);
    const blocks = Array.from(fragment.childNodes).map((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const p = document.createElement('p');
        p.textContent = node.textContent ?? '';
        return p;
      }
      return node as HTMLElement;
    });

    const stagingBox = document.createElement('div');
    stagingBox.className = 'formata-doc';
    stagingBox.style.width = `${contentW}px`;
    stagingBox.style.boxSizing = 'border-box';
    for (const block of blocks) {
      stagingBox.appendChild(block);
    }
    host.appendChild(stagingBox);

    const imgs = Array.from(stagingBox.querySelectorAll('img'));
    if (imgs.length > 0) {
      await Promise.all(
        imgs.map(
          (img) =>
            new Promise<void>((resolve) => {
              if (img.complete && img.naturalWidth > 0) {
                resolve();
                return;
              }
              if (typeof img.decode === 'function') {
                img.decode().then(() => resolve()).catch(() => resolve());
                return;
              }
              img.addEventListener('load', () => resolve(), { once: true });
              img.addEventListener('error', () => resolve(), { once: true });
            }),
        ),
      );
    }
    stagingBox.remove();

    const pages: HTMLElement[] = [];
    const createPageBox = (): HTMLElement => {
      const box = document.createElement('div');
      box.className = 'formata-doc';
      box.style.width = `${contentW}px`;
      box.style.boxSizing = 'border-box';
      host.appendChild(box);
      pages.push(box);
      return box;
    };

    let activeBox = createPageBox();

    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      const tag = block.tagName ? block.tagName.toLowerCase() : '';

      if (tag === 'ul' || tag === 'ol') {
        activeBox = splitListIntoPages(
          block as HTMLUListElement | HTMLOListElement,
          activeBox,
          contentH,
          createPageBox,
        );
        continue;
      }

      if (tag === 'table') {
        activeBox = splitTableIntoPages(
          block as HTMLTableElement,
          activeBox,
          contentH,
          createPageBox,
        );
        continue;
      }

      activeBox.appendChild(block);
      if (activeBox.scrollHeight > contentH) {
        if (activeBox.children.length > 1) {
          const prevEl = activeBox.children[activeBox.children.length - 2] as HTMLElement | undefined;
          const prevIsHeading = prevEl && HEADING_TAGS.has(prevEl.tagName.toLowerCase());

          activeBox.removeChild(block);
          if (prevIsHeading && activeBox.children.length > 1) {
            activeBox.removeChild(prevEl);
            activeBox = createPageBox();
            activeBox.appendChild(prevEl);
            activeBox.appendChild(block);
          } else {
            activeBox = createPageBox();
            activeBox.appendChild(block);
          }
        }
      }
    }

    if (pages.length > 1 && pages[pages.length - 1].childNodes.length === 0) {
      pages.pop();
    }

    const pdfDoc = await PDFDocument.create();
    const serializer = new XMLSerializer();
    const scaleX = pagePtW / pageW;
    const scaleY = pagePtH / pageH;

    for (let idx = 0; idx < pages.length; idx += 1) {
      const pageContent = pages[idx];
      const boxRect = pageContent.getBoundingClientRect();
      const pageLinks: PdfLinkAnnotation[] = [];

      pageContent.querySelectorAll('a[href]').forEach((anchor) => {
        const href = (anchor.getAttribute('href') ?? '').trim();
        if (!/^(https?:|mailto:)/i.test(href)) return;
        for (const rect of Array.from(anchor.getClientRects())) {
          if (rect.width <= 0 || rect.height <= 0) continue;
          const cssX = margin + (rect.left - boxRect.left);
          const cssYBottom = margin + (rect.bottom - boxRect.top);
          pageLinks.push({
            url: href,
            x: cssX * scaleX,
            y: (pageH - cssYBottom) * scaleY,
            width: rect.width * scaleX,
            height: rect.height * scaleY,
          });
        }
      });

      const xhtmlRoot = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
      xhtmlRoot.setAttribute(
        'style',
        `width:${pageW}px;height:${pageH}px;background:#ffffff;box-sizing:border-box;padding:${margin}px ${margin}px ${margin + footerReserve}px ${margin}px;position:relative;overflow:hidden;`,
      );

      const xhtmlStyle = document.createElementNS('http://www.w3.org/1999/xhtml', 'style');
      xhtmlStyle.textContent = scopedCss;
      xhtmlRoot.appendChild(xhtmlStyle);

      const importedContent = document.importNode(pageContent, true);
      importedContent.removeAttribute('style');
      importedContent.setAttribute('style', `width:${contentW}px;box-sizing:border-box;`);
      xhtmlRoot.appendChild(importedContent);

      if (pages.length > 1) {
        const footer = document.createElementNS('http://www.w3.org/1999/xhtml', 'div');
        footer.setAttribute(
          'style',
          `position:absolute;left:${margin}px;right:${margin}px;bottom:20px;text-align:right;font-family:"JetBrains Mono",Consolas,monospace;font-size:10.5px;color:#7d776e;`,
        );
        footer.textContent = `${idx + 1} / ${pages.length}`;
        xhtmlRoot.appendChild(footer);
      }

      const serializedXhtml = serializer.serializeToString(xhtmlRoot);
      const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${pageW}" height="${pageH}"><foreignObject x="0" y="0" width="100%" height="100%">${serializedXhtml}</foreignObject></svg>`;

      const pngBytes = await svgMarkupToPngBytes(svgMarkup, pageW, pageH, 2);
      const embedded = await pdfDoc.embedPng(pngBytes);
      const pdfPage = pdfDoc.addPage([pagePtW, pagePtH]);
      pdfPage.drawImage(embedded, {
        x: 0,
        y: 0,
        width: pagePtW,
        height: pagePtH,
      });
      attachPdfLinkAnnotations(pdfDoc, pdfPage, pageLinks);
    }

    const out = await pdfDoc.save();
    return new Uint8Array(out);
  } finally {
    host.remove();
  }
}
