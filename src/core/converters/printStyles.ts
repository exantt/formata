export const DOCUMENT_RENDER_CSS = `
.formata-doc {
  font-family: "Golos Text", "Segoe UI", Roboto, "Noto Sans", "DejaVu Sans", Arial, sans-serif;
  font-size: 14.5px;
  line-height: 1.62;
  color: #1c1b19;
  word-wrap: break-word;
  overflow-wrap: break-word;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.formata-doc > *:first-child {
  margin-top: 0;
}
.formata-doc h1,
.formata-doc h2,
.formata-doc h3,
.formata-doc h4,
.formata-doc h5,
.formata-doc h6 {
  font-family: "Golos Text", "Segoe UI", Roboto, "Noto Sans", Arial, sans-serif;
  font-weight: 700;
  line-height: 1.28;
  color: #141413;
  margin-top: 1.25em;
  margin-bottom: 0.48em;
  break-after: avoid;
  page-break-after: avoid;
}
.formata-doc h1 { font-size: 1.65em; border-bottom: 1px solid #e5dfd5; padding-bottom: 0.25em; }
.formata-doc h2 { font-size: 1.35em; }
.formata-doc h3 { font-size: 1.15em; }
.formata-doc h4 { font-size: 1.02em; }
.formata-doc p {
  margin: 0.45em 0 0.75em;
}
.formata-doc ul,
.formata-doc ol {
  margin: 0.45em 0 0.8em;
  padding-left: 1.5em;
}
.formata-doc li {
  margin: 0.28em 0;
}
.formata-doc li > p {
  margin: 0.15em 0;
}
.formata-doc strong,
.formata-doc b {
  font-weight: 700;
  color: #141413;
}
.formata-doc a {
  color: #9e4722;
  text-decoration: underline;
}
.formata-doc code {
  font-family: "JetBrains Mono", Consolas, "DejaVu Sans Mono", "Courier New", monospace;
  font-size: 0.87em;
  background-color: #efece6;
  color: #1c1b19;
  border: 1px solid #dfdad0;
  border-radius: 5px;
  padding: 1px 5px;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.formata-doc pre {
  font-family: "JetBrains Mono", Consolas, "DejaVu Sans Mono", "Courier New", monospace;
  font-size: 0.86em;
  line-height: 1.5;
  background-color: #efece6;
  border: 1px solid #dfdad0;
  border-radius: 8px;
  padding: 11px 14px;
  margin: 0.85em 0;
  white-space: pre-wrap;
  word-break: break-word;
  break-inside: avoid;
  page-break-inside: avoid;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.formata-doc pre code {
  background: transparent;
  border: none;
  padding: 0;
  border-radius: 0;
  font-size: 1em;
}
.formata-doc blockquote {
  border-left: 3.5px solid #e06d3b;
  margin: 0.85em 0;
  padding: 0.25em 1em;
  color: #4f4a43;
  background-color: #f8f5ef;
  border-radius: 0 6px 6px 0;
  break-inside: avoid;
  page-break-inside: avoid;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.formata-doc table {
  width: 100%;
  border-collapse: collapse;
  margin: 0.9em 0;
  font-size: 0.93em;
}
.formata-doc thead {
  display: table-header-group;
}
.formata-doc tr {
  break-inside: avoid;
  page-break-inside: avoid;
}
.formata-doc th,
.formata-doc td {
  border: 1px solid #d5cfc4;
  padding: 7px 10px;
  text-align: left;
  vertical-align: top;
}
.formata-doc th {
  background-color: #efece6;
  font-weight: 600;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.formata-doc hr {
  border: none;
  border-top: 1px solid #ddd6ca;
  margin: 1.1em 0;
}
.formata-doc img {
  max-width: 100%;
  height: auto;
  border-radius: 4px;
  break-inside: avoid;
  page-break-inside: avoid;
}
.formata-doc td img {
  display: block;
  margin: 4px auto;
}
.formata-math-inline {
  display: inline-block;
  vertical-align: middle;
  margin: 0 2px;
  line-height: 1;
}
.formata-math-display {
  display: block;
  text-align: center;
  margin: 12px 0;
  overflow: hidden;
  break-inside: avoid;
  page-break-inside: avoid;
}
.formata-math-inline svg,
.formata-math-display svg {
  color: #1c1b19;
  max-width: 100%;
  height: auto;
  vertical-align: middle;
}
`;

export function buildPrintableHtmlDocument(bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <style>
    @page { margin: 14mm; }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    ${DOCUMENT_RENDER_CSS}
  </style>
</head>
<body>
  <div class="formata-doc">${bodyHtml}</div>
</body>
</html>`;
}
