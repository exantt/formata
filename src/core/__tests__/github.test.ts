import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  countDetectedImages,
  createGithubAssetResolver,
  fetchGithubFile,
  parseGithubFileUrl,
} from '../github';
import {
  fitImageDimensions,
  readImageDimensions,
} from '../converters/imageDimensions';
import { rgbaToBmpBytes } from '../converters/browserImageEncoders';
import { convertDocumentBytes } from '../converters/documentEngine';
import { PdfConversionOptions } from '../converters/pdfEngine';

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

function makeResponse(
  body: Uint8Array | string,
  status = 200,
  contentType = 'application/octet-stream',
): Response {
  const bytes =
    typeof body === 'string' ? new TextEncoder().encode(body) : body;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Response(copy, {
    status,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(copy.byteLength),
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Image dimensions reader & proportional fitting', () => {
  it('reads PNG, GIF, BMP, and JPEG SOF0 dimensions from binary headers', () => {
    // 24-byte PNG header with 800x400 IHDR
    const pngHeader = new Uint8Array(24);
    pngHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    // width = 800 (0x00000320), height = 400 (0x00000190)
    pngHeader.set([0x00, 0x00, 0x03, 0x20], 16);
    pngHeader.set([0x00, 0x00, 0x01, 0x90], 20);
    expect(readImageDimensions(pngHeader, 'png')).toEqual({ width: 800, height: 400 });

    // 10-byte GIF header with 320x180
    const gifHeader = new Uint8Array([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xb4, 0x00,
    ]);
    expect(readImageDimensions(gifHeader, 'gif')).toEqual({ width: 320, height: 180 });

    // 2x1 BMP via browser encoder
    const bmp = rgbaToBmpBytes(
      new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]),
      2,
      1,
    );
    expect(readImageDimensions(bmp, 'bmp')).toEqual({ width: 2, height: 1 });

    // Minimal JPEG with SOF0 (640x480)
    const jpegHeader = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0x01, 0x11, 0x00,
    ]);
    expect(readImageDimensions(jpegHeader, 'jpg')).toEqual({ width: 640, height: 480 });
  });

  it('preserves aspect ratio when fitting with partial attributes or max bounds', () => {
    const natural = { width: 1000, height: 500 };

    expect(fitImageDimensions(natural, 400, Number.NaN, 540, 680)).toEqual({
      width: 400,
      height: 200,
    });
    expect(fitImageDimensions(natural, Number.NaN, 250, 540, 680)).toEqual({
      width: 500,
      height: 250,
    });
    expect(fitImageDimensions(natural, 600, 300, 540, 680)).toEqual({
      width: 540,
      height: 270,
    });
    expect(fitImageDimensions(natural, Number.NaN, Number.NaN, 500, 200)).toEqual({
      width: 400,
      height: 200,
    });
    expect(fitImageDimensions(null, Number.NaN, Number.NaN, 540, 680)).toEqual({
      width: 360,
      height: 240,
    });
  });
});

describe('GitHub URL parser & image detection', () => {
  it('parses blob, raw, refs/heads, refs/tags, gist, and scheme-less GitHub URLs', () => {
    const blob = parseGithubFileUrl('https://github.com/owner/repo/blob/main/README.md');
    expect(blob.rawUrl).toBe('https://raw.githubusercontent.com/owner/repo/main/README.md');
    expect(blob.fileName).toBe('README.md');
    expect(blob.formatId).toBe('md');
    expect(blob.owner).toBe('owner');
    expect(blob.repo).toBe('repo');
    expect(blob.ref).toBe('main');

    const encoded = parseGithubFileUrl(
      'https://github.com/owner/repo/blob/feature/ui/docs/my%20guide.md?plain=1#L10',
    );
    expect(encoded.rawUrl).toBe(
      'https://raw.githubusercontent.com/owner/repo/feature/ui/docs/my%20guide.md',
    );
    expect(encoded.fileName).toBe('my guide.md');
    expect(encoded.repoRootCandidates).toContain(
      'https://raw.githubusercontent.com/owner/repo/feature/',
    );
    expect(encoded.repoRootCandidates).toContain(
      'https://raw.githubusercontent.com/owner/repo/feature/ui/',
    );

    const refsHeads = parseGithubFileUrl(
      'https://github.com/owner/repo/raw/refs/heads/main/assets/shot.png',
    );
    expect(refsHeads.formatId).toBe('png');
    expect(refsHeads.ref).toBe('main');
    expect(refsHeads.rawUrl).toBe(
      'https://raw.githubusercontent.com/owner/repo/refs/heads/main/assets/shot.png',
    );

    const refsTags = parseGithubFileUrl(
      'https://raw.githubusercontent.com/owner/repo/refs/tags/v1.0.0/docs/page.html',
    );
    expect(refsTags.formatId).toBe('html');
    expect(refsTags.ref).toBe('v1.0.0');

    const gist = parseGithubFileUrl(
      'https://gist.githubusercontent.com/user/12345/raw/abc/notes.md',
    );
    expect(gist.isGist).toBe(true);
    expect(gist.formatId).toBe('md');

    const noScheme = parseGithubFileUrl('github.com/owner/repo/blob/main/README.md');
    expect(noScheme.rawUrl).toBe('https://raw.githubusercontent.com/owner/repo/main/README.md');
  });

  it('rejects repo roots, folders, non-GitHub hosts, and unsupported extensions', () => {
    expect(() => parseGithubFileUrl('https://github.com/owner/repo')).toThrow();
    expect(() => parseGithubFileUrl('https://github.com/owner/repo/tree/main')).toThrow();
    expect(() => parseGithubFileUrl('https://example.com/file.md')).toThrow();
    expect(() =>
      parseGithubFileUrl('https://github.com/owner/repo/blob/main/main.rs'),
    ).toThrow();
  });

  it('deduplicates detected images across Markdown, HTML img, and picture source tags', () => {
    const md = [
      '# Demo',
      '![first](screenshots/1.png)',
      '![dup](screenshots/1.png)',
      '<img src="screenshots/2.png" />',
      '<picture><source srcset="screenshots/dark.png"><img src="screenshots/light.png"></picture>',
    ].join('\n');
    const count = countDetectedImages(new TextEncoder().encode(md), 'md');
    expect(count).toBe(4);
  });
});

describe('GitHub asset resolver, LFS fallback & document conversions', () => {
  it('resolves relative, root-relative, GitHub blob, and Git LFS image references', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (
        url === 'https://raw.githubusercontent.com/owner/repo/feat/ui/docs/screenshots/a.png' ||
        url === 'https://raw.githubusercontent.com/owner/repo/feat/ui/img/b.png' ||
        url === 'https://raw.githubusercontent.com/owner/repo/feat/ui/assets/c.png' ||
        url === 'https://raw.githubusercontent.com/other/repo/main/pic.png'
      ) {
        return makeResponse(TINY_PNG, 200, 'text/plain');
      }
      if (url === 'https://raw.githubusercontent.com/owner/repo/feat/ui/docs/lfs.png') {
        return makeResponse(
          'version https://git-lfs.github.com/spec/v1\noid sha256:0123456789\nsize 1234\n',
          200,
          'text/plain',
        );
      }
      if (url === 'https://media.githubusercontent.com/media/owner/repo/feat/ui/docs/lfs.png') {
        return makeResponse(TINY_PNG, 200, 'image/png');
      }
      return makeResponse('Not Found', 404, 'text/plain');
    });
    vi.stubGlobal('fetch', fetchMock);

    const parsed = parseGithubFileUrl(
      'https://github.com/owner/repo/blob/feat/ui/docs/README.md',
    );
    const resolver = createGithubAssetResolver(parsed);

    const rel = await resolver('screenshots/a.png', 'html');
    const dotRel = await resolver('./screenshots/a.png', 'html');
    const parentRel = await resolver('../img/b.png', 'html');
    const rootRel = await resolver('/assets/c.png', 'html');
    const blobUrl = await resolver(
      'https://github.com/other/repo/blob/main/pic.png?raw=true',
      'html',
    );
    const lfsImg = await resolver('lfs.png', 'html');

    for (const uri of [rel, dotRel, parentRel, rootRel, blobUrl, lfsImg]) {
      expect(uri).toBeTruthy();
      expect(uri!.startsWith('data:image/png;base64,')).toBe(true);
    }

    // Confirm root-relative candidate probing tried feat/assets/c.png then feat/ui/assets/c.png
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/owner/repo/feat/assets/c.png',
      expect.any(Object),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/owner/repo/feat/ui/assets/c.png',
      expect.any(Object),
    );
    // Confirm blob?raw=true stripped query param and rewrote to raw.githubusercontent.com
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/other/repo/main/pic.png',
      expect.any(Object),
    );
  });

  it('fetches GitHub file metadata and reports friendly Russian error on 404', async () => {
    const mdContent = '# Привет\n\n![Shot](screenshots/shot.png)\n';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://raw.githubusercontent.com/exantt/formata/main/README.md') {
        return makeResponse(mdContent, 200, 'text/markdown');
      }
      return makeResponse('Not Found', 404, 'text/plain');
    });
    vi.stubGlobal('fetch', fetchMock);

    const loaded = await fetchGithubFile(
      'https://github.com/exantt/formata/blob/main/README.md',
    );
    expect(loaded.item.name).toBe('README.md');
    expect(loaded.item.ext).toBe('md');
    expect(loaded.item.includeRemoteAssets).toBe(true);
    expect(loaded.item.assetResolver).toBeTypeOf('function');
    expect(loaded.item.browserFile).toBeInstanceOf(File);
    expect(loaded.detectedImageCount).toBe(1);

    await expect(
      fetchGithubFile('https://github.com/exantt/formata/blob/main/MISSING.md'),
    ).rejects.toThrow('404');
  });

  it('embeds GitHub repository images across HTML, DOCX, RTF, and PDF exports', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (
        url === 'https://raw.githubusercontent.com/owner/repo/main/screenshots/demo.png' ||
        url === 'https://raw.githubusercontent.com/owner/repo/main/light.png' ||
        url === 'https://raw.githubusercontent.com/owner/repo/main/remote.png'
      ) {
        return makeResponse(TINY_PNG, 200, 'image/png');
      }
      return makeResponse('Not Found', 404, 'text/plain');
    });
    vi.stubGlobal('fetch', fetchMock);

    const parsed = parseGithubFileUrl(
      'https://github.com/owner/repo/blob/main/README.md',
    );
    const resolver = createGithubAssetResolver(parsed);

    const md = `# GitHub Doc

<div align="center">
  <img src="screenshots/demo.png" loading="lazy" width="320" />
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="dark.png">
  <img src="light.png">
</picture>

![Remote](https://github.com/owner/repo/blob/main/remote.png?raw=true)
`;
    const mdBytes = new TextEncoder().encode(md);
    const expectedDataUriPrefix = 'data:image/png;base64,';

    const progressUpdates: Array<{ total: number; loaded: number; failed: number }> = [];
    const htmlOuts = await convertDocumentBytes(
      mdBytes,
      'md',
      'html',
      'README',
      DEFAULT_PDF_OPTS,
      (ref) => resolver(ref, 'html'),
      {
        includeRemote: true,
        onProgress: (p) => progressUpdates.push({ ...p }),
      },
    );

    const htmlStr = new TextDecoder('utf-8').decode(htmlOuts[0].bytes);
    expect(htmlStr).toContain(expectedDataUriPrefix);
    expect(htmlStr).not.toContain('src="screenshots/demo.png"');
    expect(htmlStr).not.toContain('<picture>');
    expect(htmlStr).not.toContain('loading="lazy"');
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({
      total: 3,
      loaded: 3,
      failed: 0,
    });

    const docxOuts = await convertDocumentBytes(
      mdBytes,
      'md',
      'docx',
      'README',
      DEFAULT_PDF_OPTS,
      (ref) => resolver(ref, 'docx'),
      { includeRemote: true },
    );
    expect(docxOuts[0].bytes[0]).toBe(0x50);
    expect(docxOuts[0].bytes[1]).toBe(0x4b);
    const docxText = new TextDecoder('latin1').decode(docxOuts[0].bytes);
    expect(docxText).toContain('word/media/');

    const rtfOuts = await convertDocumentBytes(
      mdBytes,
      'md',
      'rtf',
      'README',
      DEFAULT_PDF_OPTS,
      (ref) => resolver(ref, 'rtf'),
      { includeRemote: true },
    );
    const rtfStr = new TextDecoder('utf-8').decode(rtfOuts[0].bytes);
    expect(rtfStr).toContain('\\pict\\pngblip');

    const pdfOuts = await convertDocumentBytes(
      mdBytes,
      'md',
      'pdf',
      'README',
      DEFAULT_PDF_OPTS,
      (ref) => resolver(ref, 'pdf'),
      { includeRemote: true },
    );
    expect(new TextDecoder('ascii').decode(pdfOuts[0].bytes.slice(0, 5))).toBe('%PDF-');
  });
});
