import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import {
  getCompatibleTargets,
  OUTPUT_FORMATS,
  searchFormats,
} from '../formats';
import { convertDocumentBytes } from '../converters/documentEngine';
import {
  pngBytesToIcoBytes,
  rgbaToBmpBytes,
} from '../converters/browserImageEncoders';
import { renderMarkdownWithMath } from '../converters/mathMarkdown';
import { imagesToPdfBytes, PdfConversionOptions } from '../converters/pdfEngine';
import { buildPrintableHtmlDocument } from '../converters/printStyles';
import { attachPdfLinkAnnotations } from '../converters/visualPdfRenderer';
import { htmlToRtf, rtfToHtml } from '../converters/rtf';
import { getMimeForFormat } from '../platformBridge';

const DEFAULT_PDF_OPTS: PdfConversionOptions = {
  pageSize: 'A4',
  orientation: 'portrait',
  imageScale: 2,
  imageQuality: 88,
};

// Minimal valid 1x1 red PNG
const TINY_PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0,
  0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 207, 192, 0, 0, 3, 1, 1,
  0, 24, 221, 141, 176, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

describe('Format registry & search', () => {
  it('supports Cyrillic and English queries in searchFormats', () => {
    expect(searchFormats('пдф', OUTPUT_FORMATS)[0]?.id).toBe('pdf');
    expect(searchFormats('ворд', OUTPUT_FORMATS)[0]?.id).toBe('docx');
    expect(searchFormats('жпег', OUTPUT_FORMATS)[0]?.id).toBe('jpg');
    expect(searchFormats('docx', OUTPUT_FORMATS)[0]?.id).toBe('docx');
    expect(searchFormats('webp', OUTPUT_FORMATS)[0]?.id).toBe('webp');
  });

  it('returns compatible targets excluding source format', () => {
    const docxTargets = getCompatibleTargets('docx').map((f) => f.id);
    expect(docxTargets).toContain('pdf');
    expect(docxTargets).toContain('md');
    expect(docxTargets).not.toContain('docx');

    const jpgTargets = getCompatibleTargets('jpeg').map((f) => f.id);
    expect(jpgTargets).toContain('pdf');
    expect(jpgTargets).toContain('png');
    expect(jpgTargets).not.toContain('jpg');
  });
});

describe('RTF Cyrillic round-trip', () => {
  it('decodes Windows-1251 RTF and encodes Unicode RTF with Cyrillic text', () => {
    // "Привет" in CP1251: CF F0 E8 E2 E5 F2; "мир" in CP1251: EC E8 F0
    const rtfInput =
      "{\\rtf1\\ansi\\ansicpg1251{\\fonttbl{\\f0 Arial;}}\\pard \\'cf\\'f0\\'e8\\'e2\\'e5\\'f2 \\b \\'ec\\'e8\\'f0\\b0\\par}";
    const html = rtfToHtml(new TextEncoder().encode(rtfInput));
    expect(html).toContain('Привет');
    expect(html).toContain('<strong>мир</strong>');

    const backRtf = htmlToRtf('<h1>Заголовок</h1><p>Тест <b>жирный</b> текст</p>');
    expect(backRtf).toContain('\\rtf1');
    const roundTripHtml = rtfToHtml(new TextEncoder().encode(backRtf));
    expect(roundTripHtml).toContain('Заголовок');
    expect(roundTripHtml).toContain('жирный');
  });
});

describe('Document conversions (MD ↔ DOCX ↔ HTML/TXT/RTF ↔ PDF)', () => {
  it('converts Markdown with Russian text, headings, list, and table to DOCX and back', async () => {
    const mdSample = `# Отчёт Formata

Это **важный** документ с кириллицей и *курсивом*.

- Первый пункт
- Второй пункт

| Формат | Статус |
| --- | --- |
| DOCX | Готов |
| PDF | Готов |
`;
    const mdBytes = new TextEncoder().encode(mdSample);
    const docxOuts = await convertDocumentBytes(mdBytes, 'md', 'docx', 'report', DEFAULT_PDF_OPTS);
    expect(docxOuts).toHaveLength(1);
    const docxBytes = docxOuts[0].bytes;
    // DOCX is a ZIP container starting with PK
    expect(docxBytes[0]).toBe(0x50);
    expect(docxBytes[1]).toBe(0x4b);

    const toMd = await convertDocumentBytes(docxBytes, 'docx', 'md', 'report', DEFAULT_PDF_OPTS);
    const mdResult = new TextDecoder('utf-8').decode(toMd[0].bytes);
    expect(mdResult).toContain('Отчёт Formata');
    expect(mdResult).toContain('важный');
    expect(mdResult).toContain('DOCX');

    const toHtml = await convertDocumentBytes(docxBytes, 'docx', 'html', 'report', DEFAULT_PDF_OPTS);
    const htmlResult = new TextDecoder('utf-8').decode(toHtml[0].bytes);
    expect(htmlResult).toContain('<!DOCTYPE html>');
    expect(htmlResult).toContain('Отчёт Formata');

    const toTxt = await convertDocumentBytes(docxBytes, 'docx', 'txt', 'report', DEFAULT_PDF_OPTS);
    const txtResult = new TextDecoder('utf-8').decode(toTxt[0].bytes);
    expect(txtResult).toContain('Отчёт Formata');
    expect(txtResult).toContain('Первый пункт');

    const toRtf = await convertDocumentBytes(docxBytes, 'docx', 'rtf', 'report', DEFAULT_PDF_OPTS);
    const rtfResult = new TextDecoder('utf-8').decode(toRtf[0].bytes);
    expect(rtfResult).toContain('\\rtf1');
  });

  it('converts Markdown and DOCX to valid PDF bytes with Cyrillic support', async () => {
    const mdBytes = new TextEncoder().encode('# Привет PDF\n\nКириллический абзац текста.');
    const pdfFromMd = await convertDocumentBytes(mdBytes, 'md', 'pdf', 'doc', DEFAULT_PDF_OPTS);
    expect(pdfFromMd).toHaveLength(1);
    const header = new TextDecoder('ascii').decode(pdfFromMd[0].bytes.slice(0, 5));
    expect(header).toBe('%PDF-');
    expect(pdfFromMd[0].bytes.byteLength).toBeGreaterThan(2000);

    const docxFromMd = await convertDocumentBytes(mdBytes, 'md', 'docx', 'doc', DEFAULT_PDF_OPTS);
    const pdfFromDocx = await convertDocumentBytes(
      docxFromMd[0].bytes,
      'docx',
      'pdf',
      'doc',
      DEFAULT_PDF_OPTS,
    );
    const docxPdfHeader = new TextDecoder('ascii').decode(pdfFromDocx[0].bytes.slice(0, 5));
    expect(docxPdfHeader).toBe('%PDF-');
  });
});

describe('Markdown LaTeX & Special Symbols', () => {
  it('renders inline/display LaTeX to self-contained SVG while preserving code spans, currency, and Unicode symbols', async () => {
    const md = `# Ловушки перевода единиц

- Обороты в минуту (\`dev/dak\`, rpm) → рад/с (\`rad/sn\`): \`ω = n · (2π / 60)\`
- Диаметр (\`çap\`, D) → радиус: $r = \\frac{D}{2}$
- Цена: $100 и $200, код \`$x + y$\`

$$I_A = \\frac{V_T - E_A}{R_A} = \\frac{V_T - K \\cdot \\varphi \\cdot \\omega}{R_A}$$

Дополнительно: \\(\\alpha + \\beta\\) и \\[E = mc^2\\].
`;
    const html = await renderMarkdownWithMath(md);

    expect(html).toContain('→');
    expect(html).toContain('çap');
    expect(html).toContain('<code>dev/dak</code>');
    expect(html).toContain('<code>$x + y$</code>');
    expect(html).toContain('$100 и $200');
    expect(html).toContain('class="formata-math-inline"');
    expect(html).toContain('class="formata-math-display"');
    expect(html).toContain('<svg');
    expect(html).toContain('data-tex="r = \\frac{D}{2}"');
    expect(html).toContain('data-tex="E = mc^2"');

    const mdBytes = new TextEncoder().encode(md);

    const htmlOut = await convertDocumentBytes(mdBytes, 'md', 'html', 'notes', DEFAULT_PDF_OPTS);
    const htmlStr = new TextDecoder('utf-8').decode(htmlOut[0].bytes);
    expect(htmlStr).toContain('class="formata-doc"');
    expect(htmlStr).toContain('<svg');
    expect(htmlStr).toContain('→');

    const docxOut = await convertDocumentBytes(mdBytes, 'md', 'docx', 'notes', DEFAULT_PDF_OPTS);
    const txtFromDocx = await convertDocumentBytes(docxOut[0].bytes, 'docx', 'txt', 'notes', DEFAULT_PDF_OPTS);
    const extractedTxt = new TextDecoder('utf-8').decode(txtFromDocx[0].bytes);
    expect(extractedTxt).toContain('I_A = \\frac{V_T - E_A}{R_A}');
    expect(extractedTxt).toContain('→');

    const pdfOut = await convertDocumentBytes(mdBytes, 'md', 'pdf', 'notes', DEFAULT_PDF_OPTS);
    expect(new TextDecoder('ascii').decode(pdfOut[0].bytes.slice(0, 5))).toBe('%PDF-');
  });

  it('keeps PDF page margins and embeds local relative images in MD exports', async () => {
    const printable = buildPrintableHtmlDocument('<p>Test</p>');
    expect(printable).toContain('@page { margin: 14mm; }');
    expect(printable).not.toContain('@page { margin: 0; }');

    const base64Png = btoa(String.fromCharCode(...TINY_PNG));
    const dataUri = `data:image/png;base64,${base64Png}`;
    const mdWithLocalImage = '# Скриншоты\n\n![Açılış](screenshots/acilis.png)\n';
    const mdBytes = new TextEncoder().encode(mdWithLocalImage);

    const resolver = async (ref: string) =>
      ref === 'screenshots/acilis.png' ? dataUri : null;

    const htmlOut = await convertDocumentBytes(
      mdBytes,
      'md',
      'html',
      'readme',
      DEFAULT_PDF_OPTS,
      resolver,
    );
    const htmlStr = new TextDecoder('utf-8').decode(htmlOut[0].bytes);
    expect(htmlStr).toContain(dataUri);
    expect(htmlStr).not.toContain('src="screenshots/acilis.png"');

    const docxOut = await convertDocumentBytes(
      mdBytes,
      'md',
      'docx',
      'readme',
      DEFAULT_PDF_OPTS,
      resolver,
    );
    expect(docxOut[0].bytes[0]).toBe(0x50);
    expect(docxOut[0].bytes[1]).toBe(0x4b);
  });
});

describe('Images to PDF', () => {
  it('creates single-page and merged multi-page PDF documents from images', async () => {
    const single = await imagesToPdfBytes(
      [{ bytes: TINY_PNG, format: 'png', width: 1, height: 1 }],
      { pageSize: 'A4', orientation: 'portrait' },
    );
    expect(new TextDecoder('ascii').decode(single.slice(0, 5))).toBe('%PDF-');
    const singleDoc = await PDFDocument.load(single);
    expect(singleDoc.getPageCount()).toBe(1);

    const merged = await imagesToPdfBytes(
      [
        { bytes: TINY_PNG, format: 'png', width: 1, height: 1 },
        { bytes: TINY_PNG, format: 'png', width: 1, height: 1 },
      ],
      { pageSize: 'fit', orientation: 'portrait' },
    );
    const mergedDoc = await PDFDocument.load(merged);
    expect(mergedDoc.getPageCount()).toBe(2);
  });

  it('attaches clickable URI link annotations to PDF pages', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    attachPdfLinkAnnotations(doc, page, [
      { url: 'https://github.com/atyntaevaalina', x: 72, y: 650, width: 210, height: 18 },
    ]);
    const saved = await doc.save();

    const reloaded = await PDFDocument.load(saved);
    const reloadedPage = reloaded.getPage(0);
    const annots = reloadedPage.node.lookup(PDFName.of('Annots'), PDFArray);
    expect(annots.size()).toBe(1);

    const annotDict = reloaded.context.lookup(annots.get(0), PDFDict);
    expect(annotDict.get(PDFName.of('Subtype'))).toBe(PDFName.of('Link'));
    const action = annotDict.lookup(PDFName.of('A'), PDFDict);
    const uri = action.lookup(PDFName.of('URI'), PDFString);
    expect(uri.decodeText()).toBe('https://github.com/atyntaevaalina');
  });
});

describe('Browser PWA image encoders & MIME types', () => {
  it('encodes valid 24-bit BMP and ICO containers and resolves MIME types', () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 128]);
    const bmp = rgbaToBmpBytes(rgba, 2, 1);
    expect(bmp[0]).toBe(0x42); // B
    expect(bmp[1]).toBe(0x4d); // M
    // 54-byte header + 1 row padded to 4-byte boundary (2*3 = 6 -> 8 bytes)
    expect(bmp.byteLength).toBe(62);

    const ico = pngBytesToIcoBytes(TINY_PNG, 1, 1);
    expect(ico[0]).toBe(0x00);
    expect(ico[1]).toBe(0x00);
    expect(ico[2]).toBe(0x01);
    expect(ico[3]).toBe(0x00);
    expect(ico.byteLength).toBe(22 + TINY_PNG.byteLength);

    expect(getMimeForFormat('pdf')).toBe('application/pdf');
    expect(getMimeForFormat('docx')).toContain('wordprocessingml.document');
    expect(getMimeForFormat('jpg')).toBe('image/jpeg');
    expect(getMimeForFormat('bmp')).toBe('image/bmp');
    expect(getMimeForFormat('ico')).toBe('image/x-icon');
    expect(getMimeForFormat('html')).toContain('text/html');
    expect(getMimeForFormat('md')).toContain('text/markdown');
  });
});
