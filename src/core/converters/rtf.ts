import { fitImageDimensions, readImageDimensions } from './imageDimensions';

const SKIP_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'footer',
  'headerl',
  'headerr',
  'headerf',
  'footerl',
  'footerr',
  'footerf',
  'footnote',
  'listtable',
  'listoverridetable',
  'revtbl',
  'rsidtbl',
  'xmlnstbl',
  'generator',
]);

interface RtfState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  uc: number;
  skipGroup: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeCp1251Bytes(bytes: number[]): string {
  if (bytes.length === 0) return '';
  const decoder = new TextDecoder('windows-1251');
  return decoder.decode(new Uint8Array(bytes));
}

export function rtfToHtml(bytes: Uint8Array): string {
  const src = new TextDecoder('latin1').decode(bytes);
  const stack: RtfState[] = [];
  let state: RtfState = {
    bold: false,
    italic: false,
    underline: false,
    uc: 1,
    skipGroup: false,
  };

  interface Span {
    text: string;
    bold: boolean;
    italic: boolean;
    underline: boolean;
  }

  const paragraphs: Span[][] = [[]];
  let hexBuffer: number[] = [];
  let skipChars = 0;

  const flushHex = () => {
    if (hexBuffer.length > 0 && !state.skipGroup) {
      const decoded = decodeCp1251Bytes(hexBuffer);
      paragraphs[paragraphs.length - 1].push({
        text: decoded,
        bold: state.bold,
        italic: state.italic,
        underline: state.underline,
      });
    }
    hexBuffer = [];
  };

  const pushText = (text: string) => {
    if (!text || state.skipGroup) return;
    flushHex();
    paragraphs[paragraphs.length - 1].push({
      text,
      bold: state.bold,
      italic: state.italic,
      underline: state.underline,
    });
  };

  let i = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];

    if (ch === '{') {
      flushHex();
      stack.push({ ...state });
      i += 1;
      continue;
    }

    if (ch === '}') {
      flushHex();
      state = stack.pop() ?? {
        bold: false,
        italic: false,
        underline: false,
        uc: 1,
        skipGroup: false,
      };
      skipChars = 0;
      i += 1;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (ch === '\\') {
      i += 1;
      if (i >= len) break;
      const next = src[i];

      if (next === '\\' || next === '{' || next === '}') {
        if (skipChars > 0) {
          skipChars -= 1;
        } else {
          pushText(next);
        }
        i += 1;
        continue;
      }

      if (next === '*') {
        state.skipGroup = true;
        i += 1;
        continue;
      }

      if (next === '~') {
        pushText('\u00A0');
        i += 1;
        continue;
      }

      if (next === '-') {
        i += 1;
        continue;
      }

      if (next === '_') {
        pushText('-');
        i += 1;
        continue;
      }

      if (next === '\'') {
        const hex = src.slice(i + 1, i + 3);
        const byteVal = Number.parseInt(hex, 16);
        if (!Number.isNaN(byteVal)) {
          if (skipChars > 0) {
            skipChars -= 1;
          } else if (!state.skipGroup) {
            hexBuffer.push(byteVal);
          }
          i += 3;
          continue;
        }
      }

      if (next === '\r' || next === '\n') {
        flushHex();
        if (!state.skipGroup) paragraphs.push([]);
        i += 1;
        continue;
      }

      let word = '';
      while (i < len && /[a-zA-Z]/.test(src[i])) {
        word += src[i];
        i += 1;
      }

      let paramStr = '';
      if (i < len && (src[i] === '-' || /[0-9]/.test(src[i]))) {
        if (src[i] === '-') {
          paramStr += '-';
          i += 1;
        }
        while (i < len && /[0-9]/.test(src[i])) {
          paramStr += src[i];
          i += 1;
        }
      }

      if (i < len && src[i] === ' ') {
        i += 1;
      }

      const param = paramStr.length > 0 ? Number.parseInt(paramStr, 10) : null;

      if (SKIP_DESTINATIONS.has(word)) {
        state.skipGroup = true;
        continue;
      }

      if (state.skipGroup) continue;

      switch (word) {
        case 'par':
        case 'line':
          flushHex();
          paragraphs.push([]);
          break;
        case 'tab':
          pushText('\t');
          break;
        case 'emdash':
          pushText('—');
          break;
        case 'endash':
          pushText('–');
          break;
        case 'lquote':
          pushText('‘');
          break;
        case 'rquote':
          pushText('’');
          break;
        case 'ldblquote':
          pushText('«');
          break;
        case 'rdblquote':
          pushText('»');
          break;
        case 'bullet':
          pushText('• ');
          break;
        case 'b':
          flushHex();
          state.bold = param !== 0;
          break;
        case 'i':
          flushHex();
          state.italic = param !== 0;
          break;
        case 'ul':
          flushHex();
          state.underline = param !== 0;
          break;
        case 'ulnone':
          flushHex();
          state.underline = false;
          break;
        case 'plain':
          flushHex();
          state.bold = false;
          state.italic = false;
          state.underline = false;
          break;
        case 'uc':
          if (param !== null) state.uc = Math.max(0, param);
          break;
        case 'u':
          if (param !== null) {
            const code = param < 0 ? 65536 + param : param;
            pushText(String.fromCharCode(code));
            skipChars = state.uc;
          }
          break;
        default:
          break;
      }
      continue;
    }

    if (skipChars > 0) {
      skipChars -= 1;
      i += 1;
      continue;
    }

    pushText(ch);
    i += 1;
  }

  flushHex();

  const htmlParagraphs = paragraphs
    .map((spans) => {
      if (spans.length === 0) return '';
      const coalesced: Span[] = [];
      for (const s of spans) {
        const last = coalesced[coalesced.length - 1];
        if (
          last &&
          last.bold === s.bold &&
          last.italic === s.italic &&
          last.underline === s.underline
        ) {
          last.text += s.text;
        } else {
          coalesced.push({ ...s });
        }
      }
      const merged = coalesced
        .map((s) => {
          let chunk = escapeHtml(s.text);
          if (!chunk) return '';
          if (s.bold) chunk = `<strong>${chunk}</strong>`;
          if (s.italic) chunk = `<em>${chunk}</em>`;
          if (s.underline) chunk = `<u>${chunk}</u>`;
          return chunk;
        })
        .join('');
      return merged.trim() ? `<p>${merged}</p>` : '';
    })
    .filter(Boolean);

  return htmlParagraphs.length > 0 ? htmlParagraphs.join('\n') : '<p></p>';
}

function encodeRtfText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch === '\\') {
      out += '\\\\';
    } else if (ch === '{') {
      out += '\\{';
    } else if (ch === '}') {
      out += '\\}';
    } else if (ch === '\n') {
      out += '\\line ';
    } else if (ch === '\t') {
      out += '\\tab ';
    } else if (code >= 32 && code <= 126) {
      out += ch;
    } else {
      const signed = code > 32767 ? code - 65536 : code;
      out += `\\u${signed}?`;
    }
  }
  return out;
}

function encodeDataUriToRtfPict(src: string, el: Element): string {
  const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/i.exec(src.trim());
  if (!match) return '';

  const rawType = match[1].toLowerCase();
  const isJpeg = rawType === 'jpeg' || rawType === 'jpg';
  const blip = isJpeg ? 'jpegblip' : 'pngblip';

  let bytes: Uint8Array;
  try {
    const bin = atob(match[2]);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
  } catch {
    return '';
  }

  const natural = readImageDimensions(bytes, isJpeg ? 'jpg' : 'png');
  const wAttr = Number.parseInt(el.getAttribute('width') ?? '', 10);
  const hAttr = Number.parseInt(el.getAttribute('height') ?? '', 10);
  const fitted = fitImageDimensions(natural, wAttr, hAttr, 520, 660);

  const picW = natural ? natural.width : fitted.width;
  const picH = natural ? natural.height : fitted.height;
  const twipsW = Math.round(fitted.width * 15);
  const twipsH = Math.round(fitted.height * 15);

  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }

  return `{\\pict\\${blip}\\picw${picW}\\pich${picH}\\picwgoal${twipsW}\\pichgoal${twipsH} ${hex}}`;
}

export function htmlToRtf(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild;
  const blocks: string[] = [];

  const renderInline = (node: Node, bold = false, italic = false, underline = false): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent ?? '';
      if (!raw) return '';
      let content = encodeRtfText(raw);
      if (bold) content = `{\\b ${content}}`;
      if (italic) content = `{\\i ${content}}`;
      if (underline) content = `{\\ul ${content}}`;
      return content;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') return '\\line ';
    if (tag === 'img') {
      return encodeDataUriToRtfPict(el.getAttribute('src') ?? '', el);
    }

    const nextBold = bold || tag === 'strong' || tag === 'b';
    const nextItalic = italic || tag === 'em' || tag === 'i';
    const nextUnderline = underline || tag === 'u';

    let inner = '';
    for (const child of Array.from(el.childNodes)) {
      inner += renderInline(child, nextBold, nextItalic, nextUnderline);
    }
    return inner;
  };

  const walk = (container: Element) => {
    for (const child of Array.from(container.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
        const fs = tag === 'h1' ? 36 : tag === 'h2' ? 30 : tag === 'h3' ? 26 : 24;
        const inner = renderInline(child, true, false, false);
        blocks.push(`{\\pard\\sa180\\fs${fs} ${inner}\\par}`);
      } else if (tag === 'ul' || tag === 'ol') {
        const items = Array.from(child.children).filter((c) => c.tagName.toLowerCase() === 'li');
        items.forEach((li, idx) => {
          const prefix = tag === 'ol' ? `${idx + 1}. ` : '\\bullet  ';
          blocks.push(`{\\pard\\li360\\sa100 ${prefix}${renderInline(li)}\\par}`);
        });
      } else if (tag === 'table') {
        const rows = Array.from(child.querySelectorAll('tr'));
        for (const row of rows) {
          const cells = Array.from(row.children).map((cell) => renderInline(cell));
          blocks.push(`{\\pard\\sa100 ${cells.join('  |  ')}\\par}`);
        }
      } else if (tag === 'blockquote') {
        blocks.push(`{\\pard\\li360\\sa140{\\i ${renderInline(child)}}\\par}`);
      } else if (tag === 'img') {
        const pict = encodeDataUriToRtfPict(child.getAttribute('src') ?? '', child);
        if (pict) {
          blocks.push(`{\\pard\\sa140 ${pict}\\par}`);
        }
      } else if (tag === 'p' || tag === 'pre' || tag === 'div') {
        const text = renderInline(child);
        if (text.trim()) {
          blocks.push(`{\\pard\\sa140 ${text}\\par}`);
        }
      } else {
        walk(child);
      }
    }
  };

  if (root) {
    walk(root);
    if (blocks.length === 0) {
      const fallback = encodeRtfText((root.textContent ?? '').trim());
      if (fallback) blocks.push(`{\\pard\\sa140 ${fallback}\\par}`);
    }
  }

  return [
    '{\\rtf1\\ansi\\ansicpg1251\\deff0\\uc1',
    '{\\fonttbl{\\f0\\fswiss\\fcharset204 Arial;}}',
    '\\fs22',
    ...blocks,
    '}',
  ].join('\n');
}
