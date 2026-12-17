import { marked } from 'marked';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';

let mathDocument: ReturnType<typeof mathjax.document> | null = null;
const adaptor = liteAdaptor();
let handlerRegistered = false;

function getMathDocument() {
  if (!handlerRegistered) {
    RegisterHTMLHandler(adaptor);
    handlerRegistered = true;
  }
  if (!mathDocument) {
    const tex = new TeX({ packages: AllPackages });
    const svg = new SVG({ fontCache: 'none' });
    mathDocument = mathjax.document('', { InputJax: tex, OutputJax: svg });
  }
  return mathDocument;
}

function escapeHtmlAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderTexToSvg(tex: string, display: boolean): string {
  const trimmed = tex.trim();
  if (!trimmed) return '';
  try {
    const doc = getMathDocument();
    const node = doc.convert(trimmed, { display });
    const inner = adaptor.innerHTML(node);
    if (inner && inner.includes('<svg')) {
      return inner;
    }
  } catch {
    // Fallback below if TeX has syntax errors
  }
  return `<code>${escapeHtmlText(trimmed)}</code>`;
}

export async function renderMarkdownWithMath(mdText: string): Promise<string> {
  const codePlaceholders: string[] = [];
  const mathPlaceholders: Array<{ token: string; html: string }> = [];

  const saveCode = (match: string): string => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(match);
    return `ZXFORMATACODE${idx}END`;
  };

  const saveMath = (tex: string, display: boolean): string => {
    const idx = mathPlaceholders.length;
    const token = `ZXFORMATAMATH${idx}END`;
    const svgHtml = renderTexToSvg(tex, display);
    const attrTex = escapeHtmlAttr(tex.trim());
    const wrapped = display
      ? `<div class="formata-math-display" data-tex="${attrTex}">${svgHtml}</div>`
      : `<span class="formata-math-inline" data-tex="${attrTex}">${svgHtml}</span>`;
    mathPlaceholders.push({ token, html: wrapped });
    return token;
  };

  // 1. Protect fenced code blocks (```...``` or ~~~...~~~)
  let work = mdText.replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (m) =>
    saveCode(m),
  );

  // 2. Protect inline code spans (`...`)
  work = work.replace(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1/g, (m) => saveCode(m));

  // 3. Extract display math: $$...$$ and \[...\]
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_m, inner: string) => saveMath(inner, true));
  work = work.replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => saveMath(inner, true));

  // 4. Extract inline math: \(...\) and $...$
  work = work.replace(/\\\(([\s\S]+?)\\\)/g, (_m, inner: string) => saveMath(inner, false));
  work = work.replace(
    /(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)(?<!\\)\$(?![\d.,])/g,
    (full, inner: string) => {
      if (/^\d+([.,]\d+)?$/.test(inner.trim())) {
        return full;
      }
      return saveMath(inner, false);
    },
  );

  // 5. Restore protected code blocks & spans so marked formats them normally
  work = work.replace(/ZXFORMATACODE(\d+)END/g, (_m, idxStr: string) => {
    const idx = Number.parseInt(idxStr, 10);
    return codePlaceholders[idx] ?? '';
  });

  let html = await marked.parse(work, { gfm: true, breaks: false });

  // 6. Restore rendered MathJax SVG wrappers
  for (const entry of mathPlaceholders) {
    html = html.split(entry.token).join(entry.html);
  }

  // Unwrap <p><div class="formata-math-display">...</div></p>
  html = html.replace(
    /<p>\s*(<div class="formata-math-display"[\s\S]*?<\/div>)\s*<\/p>/g,
    '$1',
  );

  return html;
}
