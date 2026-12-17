import {
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { fitImageDimensions, readImageDimensions } from './imageDimensions';

interface InlineStyle {
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
}

type ParagraphChild = TextRun | ImageRun;
type DocxBlock = Paragraph | Table;

function decodeDataUriImage(
  src: string,
): { data: Uint8Array; type: 'png' | 'jpg' | 'gif' | 'bmp' } | null {
  const match = /^data:image\/(png|jpeg|jpg|gif|bmp);base64,([A-Za-z0-9+/=]+)$/i.exec(src.trim());
  if (!match) return null;
  const rawType = match[1].toLowerCase();
  const type = rawType === 'jpeg' ? 'jpg' : (rawType as 'png' | 'jpg' | 'gif' | 'bmp');
  const bin = atob(match[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return { data: bytes, type };
}

function collectInlineRuns(node: Node, style: InlineStyle = {}): ParagraphChild[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? '';
    if (!text) return [];
    return [
      new TextRun({
        text,
        bold: style.bold,
        italics: style.italics,
        underline: style.underline ? {} : undefined,
        strike: style.strike,
        font: style.code ? 'Consolas' : undefined,
      }),
    ];
  }

  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (tag === 'br') {
    return [new TextRun({ break: 1 })];
  }

  if (el.hasAttribute('data-tex')) {
    const tex = el.getAttribute('data-tex') ?? '';
    return tex ? [new TextRun({ text: tex, italics: true, font: 'Consolas' })] : [];
  }

  if (tag === 'img') {
    const src = el.getAttribute('src') ?? '';
    const decoded = decodeDataUriImage(src);
    if (!decoded) return [];
    const wAttr = Number.parseInt(el.getAttribute('width') ?? '', 10);
    const hAttr = Number.parseInt(el.getAttribute('height') ?? '', 10);
    const natural = readImageDimensions(decoded.data, decoded.type);
    const { width, height } = fitImageDimensions(natural, wAttr, hAttr, 540, 680);
    return [
      new ImageRun({
        data: decoded.data,
        type: decoded.type,
        transformation: { width, height },
      }),
    ];
  }

  const nextStyle: InlineStyle = {
    bold: style.bold || tag === 'strong' || tag === 'b',
    italics: style.italics || tag === 'em' || tag === 'i',
    underline: style.underline || tag === 'u',
    strike: style.strike || tag === 's' || tag === 'del' || tag === 'strike',
    code: style.code || tag === 'code' || tag === 'kbd',
  };

  const runs: ParagraphChild[] = [];
  for (const child of Array.from(el.childNodes)) {
    runs.push(...collectInlineRuns(child, nextStyle));
  }
  return runs;
}

function mapHeading(tag: string): (typeof HeadingLevel)[keyof typeof HeadingLevel] | undefined {
  switch (tag) {
    case 'h1':
      return HeadingLevel.HEADING_1;
    case 'h2':
      return HeadingLevel.HEADING_2;
    case 'h3':
      return HeadingLevel.HEADING_3;
    case 'h4':
      return HeadingLevel.HEADING_4;
    case 'h5':
      return HeadingLevel.HEADING_5;
    case 'h6':
      return HeadingLevel.HEADING_6;
    default:
      return undefined;
  }
}

function buildTable(tableEl: Element): Table {
  const rowEls = Array.from(tableEl.querySelectorAll('tr'));
  const rows = rowEls.map((tr, rowIndex) => {
    const cellEls = Array.from(tr.children).filter(
      (c) => c.tagName.toLowerCase() === 'td' || c.tagName.toLowerCase() === 'th',
    );
    const isHeader = rowIndex === 0 && cellEls.some((c) => c.tagName.toLowerCase() === 'th');

    const cells = (cellEls.length > 0 ? cellEls : [tr]).map((cell) => {
      const runs = collectInlineRuns(cell, { bold: isHeader });
      return new TableCell({
        shading: isHeader
          ? { fill: 'ECE8DF', type: ShadingType.CLEAR, color: 'auto' }
          : undefined,
        children: [
          new Paragraph({
            children: runs.length > 0 ? runs : [new TextRun('')],
          }),
        ],
      });
    });

    return new TableRow({ children: cells });
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 1, color: 'C8C2B8' },
      bottom: { style: BorderStyle.SINGLE, size: 1, color: 'C8C2B8' },
      left: { style: BorderStyle.SINGLE, size: 1, color: 'C8C2B8' },
      right: { style: BorderStyle.SINGLE, size: 1, color: 'C8C2B8' },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: 'DDD8CE' },
      insideVertical: { style: BorderStyle.SINGLE, size: 1, color: 'DDD8CE' },
    },
    rows:
      rows.length > 0
        ? rows
        : [
            new TableRow({
              children: [new TableCell({ children: [new Paragraph('')] })],
            }),
          ],
  });
}

function walkBlocks(container: Element, out: DocxBlock[], listDepth = 0): void {
  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = (child.textContent ?? '').trim();
      if (text) {
        out.push(new Paragraph({ children: [new TextRun(text)] }));
      }
      continue;
    }

    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const el = child as Element;
    const tag = el.tagName.toLowerCase();

    if (el.classList.contains('formata-math-display') && el.hasAttribute('data-tex')) {
      const tex = el.getAttribute('data-tex') ?? '';
      out.push(
        new Paragraph({
          indent: { left: 360 },
          spacing: { before: 120, after: 120 },
          children: [new TextRun({ text: tex, italics: true, font: 'Consolas' })],
        }),
      );
      continue;
    }

    const heading = mapHeading(tag);
    if (heading) {
      const runs = collectInlineRuns(el);
      out.push(
        new Paragraph({
          heading,
          spacing: { before: 220, after: 120 },
          children: runs.length > 0 ? runs : [new TextRun('')],
        }),
      );
      continue;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(el.children).filter((c) => c.tagName.toLowerCase() === 'li');
      items.forEach((li, index) => {
        const inlineRuns: ParagraphChild[] = [];
        const nestedLists: Element[] = [];
        for (const liChild of Array.from(li.childNodes)) {
          if (
            liChild.nodeType === Node.ELEMENT_NODE &&
            ['ul', 'ol'].includes((liChild as Element).tagName.toLowerCase())
          ) {
            nestedLists.push(liChild as Element);
          } else {
            inlineRuns.push(...collectInlineRuns(liChild));
          }
        }

        if (tag === 'ul') {
          out.push(
            new Paragraph({
              bullet: { level: Math.min(listDepth, 4) },
              spacing: { after: 80 },
              children: inlineRuns.length > 0 ? inlineRuns : [new TextRun('')],
            }),
          );
        } else {
          out.push(
            new Paragraph({
              indent: { left: 360 * (listDepth + 1) },
              spacing: { after: 80 },
              children: [new TextRun({ text: `${index + 1}. `, bold: true }), ...inlineRuns],
            }),
          );
        }

        for (const nested of nestedLists) {
          const wrapper = el.ownerDocument.createElement('div');
          wrapper.appendChild(nested.cloneNode(true));
          walkBlocks(wrapper, out, listDepth + 1);
        }
      });
      continue;
    }

    if (tag === 'table') {
      out.push(buildTable(el));
      out.push(new Paragraph({ text: '', spacing: { after: 120 } }));
      continue;
    }

    if (tag === 'blockquote') {
      const runs = collectInlineRuns(el, { italics: true });
      out.push(
        new Paragraph({
          indent: { left: 420 },
          spacing: { before: 120, after: 120 },
          children: runs.length > 0 ? runs : [new TextRun('')],
        }),
      );
      continue;
    }

    if (tag === 'pre') {
      const codeLines = (el.textContent ?? '').split(/\r?\n/);
      for (const line of codeLines) {
        out.push(
          new Paragraph({
            indent: { left: 240 },
            spacing: { after: 40 },
            children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 20 })],
          }),
        );
      }
      continue;
    }

    if (tag === 'hr') {
      out.push(
        new Paragraph({
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D0C9BE' } },
          spacing: { before: 140, after: 140 },
        }),
      );
      continue;
    }

    if (tag === 'p') {
      const runs = collectInlineRuns(el);
      out.push(
        new Paragraph({
          spacing: { after: 140 },
          children: runs.length > 0 ? runs : [new TextRun('')],
        }),
      );
      continue;
    }

    if (tag === 'img' || tag === 'a') {
      const runs = collectInlineRuns(el);
      if (runs.length > 0) {
        out.push(
          new Paragraph({
            spacing: { before: 80, after: 140 },
            children: runs,
          }),
        );
      }
      continue;
    }

    if (tag === 'figcaption') {
      const runs = collectInlineRuns(el, { italics: true });
      if (runs.length > 0) {
        out.push(
          new Paragraph({
            spacing: { before: 40, after: 120 },
            children: runs,
          }),
        );
      }
      continue;
    }

    walkBlocks(el, out, listDepth);
  }
}

export async function htmlToDocxBytes(html: string): Promise<Uint8Array> {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(`<div>${html}</div>`, 'text/html');
  const root = parsed.body.firstElementChild;
  const children: DocxBlock[] = [];

  if (root) {
    walkBlocks(root, children);
  }

  if (children.length === 0) {
    children.push(new Paragraph({ text: '' }));
  }

  const doc = new Document({
    sections: [
      {
        properties: {},
        children,
      },
    ],
  });

  const ab = await Packer.toArrayBuffer(doc);
  return new Uint8Array(ab);
}
