import {
  FORMATS,
  FormatId,
  getExtensionFromName,
  normalizeExtension,
} from './formats';
import {
  getMimeForFormat,
  isTauriRuntime,
  SelectedFileItem,
} from './platformBridge';

export interface ParsedGithubFileUrl {
  inputUrl: string;
  canonicalPageUrl: string;
  rawUrl: string;
  rawDirUrl: string;
  repoRootCandidates: string[];
  owner: string;
  repo: string;
  ref: string;
  filePath: string;
  fileName: string;
  formatId: FormatId;
  isGist: boolean;
}

export interface LoadedGithubFile {
  parsed: ParsedGithubFileUrl;
  item: SelectedFileItem;
  detectedImageCount: number;
}

class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function buildRepoRootCandidates(
  owner: string,
  repo: string,
  refAndPathSegments: string[],
): string[] {
  if (refAndPathSegments.length < 2) return [];
  const candidates: string[] = [];

  // Handle explicit refs/heads/<branch>/... or refs/tags/<tag>/...
  if (
    refAndPathSegments[0] === 'refs' &&
    (refAndPathSegments[1] === 'heads' || refAndPathSegments[1] === 'tags') &&
    refAndPathSegments.length >= 4
  ) {
    const maxK = Math.min(refAndPathSegments.length - 1, 6);
    for (let k = 3; k <= maxK; k += 1) {
      candidates.push(
        `https://raw.githubusercontent.com/${owner}/${repo}/${refAndPathSegments.slice(0, k).join('/')}/`,
      );
    }
    return candidates;
  }

  // Try progressive branch prefixes (supports branches with slashes like feat/ui)
  const maxK = Math.min(refAndPathSegments.length - 1, 4);
  for (let k = 1; k <= maxK; k += 1) {
    candidates.push(
      `https://raw.githubusercontent.com/${owner}/${repo}/${refAndPathSegments.slice(0, k).join('/')}/`,
    );
  }
  return candidates;
}

function rewriteGithubBlobOrRawUrl(urlStr: string): string | null {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    return null;
  }

  const segs = url.pathname.split('/').filter(Boolean);
  if (segs.length < 5) return null;

  const [owner, repo, kind, ...rest] = segs;
  if (kind !== 'blob' && kind !== 'raw') return null;

  return `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`;
}

export function parseGithubFileUrl(rawInput: string): ParsedGithubFileUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Вставьте ссылку на файл из GitHub-репозитория');
  }

  const normalizedInput = /^(github\.com|www\.github\.com|raw\.githubusercontent\.com|gist\.githubusercontent\.com)\//i.test(
    trimmed,
  )
    ? `https://${trimmed}`
    : trimmed;

  let url: URL;
  try {
    url = new URL(normalizedInput);
  } catch {
    throw new Error('Некорректный URL. Укажите полную ссылку вида https://github.com/owner/repo/blob/main/README.md');
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Поддерживаются только ссылки http:// и https://');
  }

  const host = url.hostname.toLowerCase();
  const segs = url.pathname.split('/').filter(Boolean);

  let owner = '';
  let repo = '';
  let ref = '';
  let fileSegments: string[] = [];
  let rawUrl = '';
  let canonicalPageUrl = '';
  let repoRootCandidates: string[] = [];
  let isGist = false;

  if (host === 'github.com' || host === 'www.github.com') {
    if (segs.length < 2) {
      throw new Error('Укажите ссылку на конкретный файл в репозитории, а не на профиль или сайт');
    }
    owner = segs[0];
    repo = segs[1];

    if (segs.length === 2 || segs[2] === 'tree') {
      throw new Error(
        'Указана ссылка на репозиторий или папку. Откройте нужный файл на GitHub и скопируйте ссылку (/blob/...)',
      );
    }

    const kind = segs[2];
    if (kind !== 'blob' && kind !== 'raw') {
      throw new Error(
        'Неподдерживаемый тип ссылки GitHub. Нужна ссылка на файл (/blob/... или /raw/...)',
      );
    }

    const rest = segs.slice(3);
    if (rest.length < 2) {
      throw new Error('В ссылке отсутствует ветка или путь к файлу');
    }

    if (
      rest[0] === 'refs' &&
      (rest[1] === 'heads' || rest[1] === 'tags') &&
      rest.length >= 4
    ) {
      ref = safeDecodeURIComponent(rest[2]);
      fileSegments = rest.slice(3);
    } else {
      ref = safeDecodeURIComponent(rest[0]);
      fileSegments = rest.slice(1);
    }

    rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`;
    canonicalPageUrl = `https://github.com/${owner}/${repo}/blob/${rest.join('/')}`;
    repoRootCandidates = buildRepoRootCandidates(owner, repo, rest);
  } else if (host === 'raw.githubusercontent.com') {
    if (segs.length < 4) {
      throw new Error('Некорректная raw-ссылка GitHub');
    }
    owner = segs[0];
    repo = segs[1];
    const rest = segs.slice(2);

    if (
      rest[0] === 'refs' &&
      (rest[1] === 'heads' || rest[1] === 'tags') &&
      rest.length >= 4
    ) {
      ref = safeDecodeURIComponent(rest[2]);
      fileSegments = rest.slice(3);
    } else {
      ref = safeDecodeURIComponent(rest[0]);
      fileSegments = rest.slice(1);
    }

    rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join('/')}`;
    canonicalPageUrl = `https://github.com/${owner}/${repo}/blob/${rest.join('/')}`;
    repoRootCandidates = buildRepoRootCandidates(owner, repo, rest);
  } else if (host === 'gist.githubusercontent.com') {
    if (segs.length < 4 || segs[2] !== 'raw') {
      throw new Error('Некорректная raw-ссылка Gist');
    }
    isGist = true;
    owner = segs[0];
    repo = `gist:${segs[1]}`;
    const rest = segs.slice(3);
    if (rest.length >= 2) {
      ref = safeDecodeURIComponent(rest[0]);
      fileSegments = rest.slice(1);
      repoRootCandidates = [`https://gist.githubusercontent.com/${owner}/${segs[1]}/raw/${rest[0]}/`];
    } else {
      ref = 'raw';
      fileSegments = rest;
      repoRootCandidates = [`https://gist.githubusercontent.com/${owner}/${segs[1]}/raw/`];
    }
    rawUrl = `https://gist.githubusercontent.com/${segs.join('/')}`;
    canonicalPageUrl = `https://gist.github.com/${owner}/${segs[1]}`;
  } else {
    throw new Error('Поддерживаются только ссылки GitHub (github.com, raw.githubusercontent.com, gist.githubusercontent.com)');
  }

  const decodedSegments = fileSegments.map(safeDecodeURIComponent);
  const filePath = decodedSegments.join('/');
  const fileName = decodedSegments[decodedSegments.length - 1] ?? '';
  if (!fileName) {
    throw new Error('Не удалось определить имя файла из ссылки');
  }

  const rawExt = getExtensionFromName(fileName);
  const formatId = normalizeExtension(rawExt);
  if (!formatId || !FORMATS[formatId].canInput) {
    const extDisplay = rawExt ? `.${rawExt}` : 'без расширения';
    throw new Error(
      `Формат файла (${extDisplay}) не поддерживается для конвертации. Поддерживаются: DOCX, PDF, MD, HTML, TXT, RTF, JPG, PNG, WEBP, BMP, ICO, SVG`,
    );
  }

  const rawDirUrl = new URL('./', rawUrl).toString();

  return {
    inputUrl: trimmed,
    canonicalPageUrl,
    rawUrl,
    rawDirUrl,
    repoRootCandidates,
    owner,
    repo,
    ref,
    filePath,
    fileName,
    formatId,
    isGist,
  };
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function toMediaLfsUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.hostname.toLowerCase() !== 'raw.githubusercontent.com') return null;
    const segs = url.pathname.split('/').filter(Boolean);
    if (segs.length < 4) return null;
    return `https://media.githubusercontent.com/media/${segs.join('/')}${url.search}`;
  } catch {
    return null;
  }
}

function isGitLfsPointer(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength >= 1024) return false;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return text.startsWith('version https://git-lfs.github.com/spec/v1');
}

async function fetchRawOnce(
  url: string,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) {
      throw new HttpStatusError(resp.status, `HTTP ${resp.status}`);
    }
    const contentLengthHeader = resp.headers.get('content-length');
    if (contentLengthHeader) {
      const len = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(len) && len > maxBytes) {
        throw new Error(`Файл слишком большой (лимит ${Math.round(maxBytes / (1024 * 1024))} МБ)`);
      }
    }
    const buf = await resp.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new Error(`Файл слишком большой (лимит ${Math.round(maxBytes / (1024 * 1024))} МБ)`);
    }
    return {
      bytes: new Uint8Array(buf),
      contentType: resp.headers.get('content-type') ?? '',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBytesWithTimeout(
  url: string,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const first = await fetchRawOnce(url, timeoutMs, maxBytes);
  if (isGitLfsPointer(first.bytes)) {
    const lfsUrl = toMediaLfsUrl(url);
    if (lfsUrl) {
      return fetchRawOnce(lfsUrl, timeoutMs, maxBytes);
    }
  }
  return first;
}

function detectImageMime(
  bytes: Uint8Array,
  contentType: string,
  urlPath: string,
): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x01 &&
    bytes[3] === 0x00
  ) {
    return 'image/x-icon';
  }

  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
    .trimStart();
  if (
    /^<svg[\s>]/i.test(headText) ||
    (/^<\?xml/i.test(headText) && /<svg[\s>]/i.test(headText)) ||
    (/^<!--[\s\S]*?-->\s*<svg[\s>]/i.test(headText))
  ) {
    return 'image/svg+xml';
  }

  const cleanCt = contentType.split(';')[0].trim().toLowerCase();
  if (
    cleanCt.startsWith('image/') &&
    cleanCt !== 'image/svg'
  ) {
    return cleanCt;
  }

  let cleanPath = urlPath;
  try {
    cleanPath = new URL(urlPath).pathname;
  } catch {
    cleanPath = urlPath.split(/[?#]/)[0] ?? '';
  }
  const ext = getExtensionFromName(cleanPath);
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'svg':
      return 'image/svg+xml';
    case 'ico':
      return 'image/x-icon';
    case 'avif':
      return 'image/avif';
    default:
      return null;
  }
}

async function rasterizeImageBytesToPng(
  bytes: Uint8Array,
  mime: string,
  svgScale = 2,
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return null;
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blobMime = mime === 'image/svg+xml' ? 'image/svg+xml;charset=utf-8' : mime;
  const blob = new Blob([copy], { type: blobMime });
  const blobUrl = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = blobUrl;
    });

    let w = img.naturalWidth || 512;
    let h = img.naturalHeight || 512;
    if (mime === 'image/svg+xml') {
      w = Math.round(w * svgScale);
      h = Math.round(h * svgScale);
    }

    const maxDim = 4096;
    if (w > maxDim || h > maxDim) {
      const ratio = Math.min(maxDim / w, maxDim / h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/png');
    });
    if (!pngBlob) return null;

    return new Uint8Array(await pngBlob.arrayBuffer());
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export function createGithubAssetResolver(
  parsed: ParsedGithubFileUrl,
): (assetRef: string, targetFormat: FormatId) => Promise<string | null> {
  return async (assetRef: string, targetFormat: FormatId): Promise<string | null> => {
    const trimmed = assetRef.trim();
    if (!trimmed) return null;

    const withoutHash = trimmed.split('#')[0]?.trim() ?? '';
    if (
      !withoutHash ||
      /^(data:|blob:|mailto:|javascript:)/i.test(withoutHash)
    ) {
      return null;
    }

    const isHttp = /^https?:\/\//i.test(withoutHash);
    const isProtoRel = withoutHash.startsWith('//');
    const cleanRef = isHttp || isProtoRel ? withoutHash : withoutHash.replace(/\\/g, '/');

    const candidateUrls: string[] = [];

    if (isProtoRel) {
      const full = `https:${cleanRef}`;
      candidateUrls.push(rewriteGithubBlobOrRawUrl(full) ?? full);
    } else if (isHttp) {
      let normalizedUrl = rewriteGithubBlobOrRawUrl(cleanRef) ?? cleanRef;
      try {
        const u = new URL(normalizedUrl);
        if (
          u.hostname.toLowerCase() === 'raw.githubusercontent.com' &&
          (u.searchParams.get('raw') === 'true' || u.searchParams.get('raw') === '1')
        ) {
          u.searchParams.delete('raw');
          normalizedUrl = u.toString();
        }
      } catch {
        // Keep original
      }
      candidateUrls.push(normalizedUrl);
    } else if (cleanRef.startsWith('/')) {
      const relFromRoot = cleanRef.replace(/^\/+/, '');
      for (const root of parsed.repoRootCandidates) {
        candidateUrls.push(`${root}${relFromRoot}`);
      }
      if (candidateUrls.length === 0) {
        candidateUrls.push(new URL(cleanRef, parsed.rawDirUrl).toString());
      }
    } else {
      candidateUrls.push(new URL(cleanRef, parsed.rawDirUrl).toString());
    }

    let fetched: { bytes: Uint8Array; contentType: string } | null = null;
    let fetchedUrl = candidateUrls[0] ?? '';

    for (const url of candidateUrls) {
      try {
        fetched = await fetchBytesWithTimeout(url, 15_000, 30 * 1024 * 1024);
        fetchedUrl = url;
        break;
      } catch {
        // Try next candidate
      }
    }

    if (!fetched) return null;

    const detectedMime = detectImageMime(fetched.bytes, fetched.contentType, fetchedUrl);
    if (!detectedMime) return null;

    let finalBytes = fetched.bytes;
    let finalMime = detectedMime;

    const needsRasterFromVector =
      detectedMime === 'image/svg+xml' &&
      (targetFormat === 'docx' ||
        targetFormat === 'rtf' ||
        (targetFormat === 'pdf' && !isTauriRuntime()));

    const needsRasterFormat =
      detectedMime === 'image/webp' ||
      detectedMime === 'image/avif' ||
      detectedMime === 'image/x-icon' ||
      ((detectedMime === 'image/gif' || detectedMime === 'image/bmp') &&
        targetFormat === 'rtf');

    if (needsRasterFromVector || needsRasterFormat) {
      const pngBytes = await rasterizeImageBytesToPng(
        fetched.bytes,
        detectedMime,
        detectedMime === 'image/svg+xml' ? 2 : 1,
      );
      if (pngBytes && pngBytes.byteLength > 0) {
        finalBytes = pngBytes;
        finalMime = 'image/png';
      }
    }

    return `data:${finalMime};base64,${uint8ArrayToBase64(finalBytes)}`;
  };
}

export function countDetectedImages(bytes: Uint8Array, formatId: FormatId): number {
  if (formatId !== 'md' && formatId !== 'html') return 0;
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const refs = new Set<string>();

  if (formatId === 'md') {
    const mdImgRegex = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = mdImgRegex.exec(text)) !== null) {
      if (m[1]) refs.add(m[1].trim());
    }
  }

  const htmlImgRegex = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi;
  let hm: RegExpExecArray | null;
  while ((hm = htmlImgRegex.exec(text)) !== null) {
    const src = (hm[1] ?? hm[2] ?? hm[3] ?? '').trim();
    if (src && !/^data:/i.test(src)) refs.add(src);
  }

  const sourceSrcsetRegex = /<source\b[^>]*\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  let sm: RegExpExecArray | null;
  while ((sm = sourceSrcsetRegex.exec(text)) !== null) {
    const srcset = (sm[1] ?? sm[2] ?? '').trim();
    const first = srcset.split(',')[0]?.trim().split(/\s+/)[0]?.trim() ?? '';
    if (first && !/^data:/i.test(first)) refs.add(first);
  }

  return refs.size;
}

export async function fetchGithubFile(rawUrlInput: string): Promise<LoadedGithubFile> {
  const parsed = parseGithubFileUrl(rawUrlInput);

  let fetched: { bytes: Uint8Array; contentType: string };
  try {
    fetched = await fetchBytesWithTimeout(parsed.rawUrl, 25_000, 80 * 1024 * 1024);
  } catch (err) {
    if (err instanceof HttpStatusError) {
      if (err.status === 404) {
        throw new Error(
          'Файл не найден (404). Убедитесь, что репозиторий публичный и ссылка ведёт на существующий файл',
        );
      }
      if (err.status === 403 || err.status === 429) {
        throw new Error(
          'GitHub временно ограничил число запросов. Попробуйте повторить через минуту',
        );
      }
      throw new Error(`Ошибка загрузки с GitHub (HTTP ${err.status})`);
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Превышено время ожидания загрузки файла с GitHub');
    }
    throw new Error(
      err instanceof Error
        ? `Не удалось загрузить файл с GitHub: ${err.message}`
        : 'Не удалось загрузить файл с GitHub. Проверьте подключение к интернету',
    );
  }

  const mime = getMimeForFormat(parsed.formatId);
  const copy = new Uint8Array(fetched.bytes.byteLength);
  copy.set(fetched.bytes);
  const browserFile = new File([copy], parsed.fileName, { type: mime });
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

  const item: SelectedFileItem = {
    id,
    name: parsed.fileName,
    ext: parsed.formatId,
    size: fetched.bytes.byteLength,
    browserFile,
    assetResolver: createGithubAssetResolver(parsed),
    includeRemoteAssets: true,
  };

  return {
    parsed,
    item,
    detectedImageCount: countDetectedImages(fetched.bytes, parsed.formatId),
  };
}
