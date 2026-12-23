import { describe, expect, it } from 'vitest';
import {
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFRef,
  StandardFonts,
} from 'pdf-lib';
import {
  CalibrationPoint,
  DecodedImageHandle,
  PdfImageCodec,
  analyzePdfForCompression,
  compressPdfToTargetSize,
  levelToParams,
  renderPreviewAtParams,
  solveParamsForTargetSize,
  unfilterPredictor,
} from '../converters/pdfCompressor';

// Deterministic minimal JPEG header + payload sized cleanly from (width, height, quality)
function makeFakeJpeg(width: number, height: number, quality: number): Uint8Array {
  const areaFactor = Math.max(0.08, (width * height) / (400 * 300));
  const payloadLen = Math.max(
    400,
    Math.round(32000 * areaFactor * Math.pow(quality, 1.5)),
  );
  const bytes = new Uint8Array(payloadLen);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  for (let i = 4; i < payloadLen - 2; i += 1) {
    bytes[i] = (i * 37 + Math.round(quality * 100)) & 0xff;
  }
  bytes[payloadLen - 2] = 0xff;
  bytes[payloadLen - 1] = 0xd9;
  return bytes;
}

function createMockCodec(): PdfImageCodec {
  return {
    async decodeJpeg(_bytes, width, height): Promise<DecodedImageHandle> {
      return { width, height, data: { kind: 'jpeg', width, height } };
    },
    async fromRgba(rgba, width, height): Promise<DecodedImageHandle> {
      return { width, height, data: { kind: 'rgba', width, height, len: rgba.length } };
    },
    async encodeJpeg(_handle, outWidth, outHeight, quality) {
      const bytes = makeFakeJpeg(outWidth, outHeight, quality);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return {
        bytes,
        blob: new Blob([copy], { type: 'image/jpeg' }),
        width: outWidth,
        height: outHeight,
      };
    },
    async encodeOriginalPreview() {
      return new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    },
    async renderPdfPage(_pdfBytes, _pageNumber, scale) {
      const w = Math.round(595 * scale);
      const h = Math.round(842 * scale);
      return {
        handle: { width: w, height: h, data: { kind: 'page', w, h } },
        pdfWidth: 595,
        pdfHeight: 842,
      };
    },
  };
}

async function createSamplePdfWithImageAndSMask(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Formata Vector Text Header', { x: 48, y: 780, size: 18, font });

  // Main 400x300 RGB image stream (large enough to pass thresholds)
  const mainJpeg = makeFakeJpeg(400, 300, 0.98);
  const smaskData = new Uint8Array(400 * 300); // alpha mask raw bytes
  smaskData.fill(255);

  const smaskDict = doc.context.obj({
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: 400,
    Height: 300,
    ColorSpace: PDFName.of('DeviceGray'),
    BitsPerComponent: 8,
    Length: smaskData.byteLength,
  });
  const smaskRef = doc.context.register(PDFRawStream.of(smaskDict, smaskData));

  const imgDict = doc.context.obj({
    Type: PDFName.of('XObject'),
    Subtype: PDFName.of('Image'),
    Width: 400,
    Height: 300,
    ColorSpace: PDFName.of('DeviceRGB'),
    BitsPerComponent: 8,
    Filter: PDFName.of('DCTDecode'),
    Length: mainJpeg.byteLength,
    SMask: smaskRef,
  });
  const imgRef = doc.context.register(PDFRawStream.of(imgDict, mainJpeg));

  const xObjects = doc.context.obj({ Im1: imgRef });
  page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: page.node.Resources()?.lookup(PDFName.of('Font')), XObject: xObjects }));
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

describe('levelToParams', () => {
  it('produces monotonically increasing quality and scale across [0, 1]', () => {
    let prev = levelToParams(0);
    expect(prev.jpegQuality).toBeGreaterThanOrEqual(0.18);
    expect(prev.imageScale).toBeGreaterThanOrEqual(0.25);

    for (let i = 1; i <= 20; i += 1) {
      const level = i / 20;
      const cur = levelToParams(level);
      expect(cur.jpegQuality).toBeGreaterThanOrEqual(prev.jpegQuality);
      expect(cur.imageScale).toBeGreaterThanOrEqual(prev.imageScale);
      expect(cur.rasterDpiScale).toBeGreaterThanOrEqual(prev.rasterDpiScale);
      prev = cur;
    }
    expect(prev.jpegQuality).toBeLessThanOrEqual(0.92);
    expect(prev.imageScale).toBe(1);
  });
});

describe('solveParamsForTargetSize', () => {
  const curve: CalibrationPoint[] = [
    { level: 0.0, estimatedBytes: 100_000, params: levelToParams(0.0) },
    { level: 0.5, estimatedBytes: 300_000, params: levelToParams(0.5) },
    { level: 1.0, estimatedBytes: 700_000, params: levelToParams(1.0) },
  ];

  it('clamps below min and above max', () => {
    expect(solveParamsForTargetSize(curve, 50_000).params.level).toBe(0);
    expect(solveParamsForTargetSize(curve, 900_000).params.level).toBe(1);
  });

  it('interpolates accurately between bracketing calibration points', () => {
    const mid = solveParamsForTargetSize(curve, 200_000);
    expect(mid.params.level).toBeCloseTo(0.25, 2);

    const upper = solveParamsForTargetSize(curve, 500_000);
    expect(upper.params.level).toBeCloseTo(0.75, 2);
  });
});

describe('unfilterPredictor', () => {
  it('decodes TIFF predictor 2 (horizontal differencing)', () => {
    // 3 pixels RGB: (10, 20, 30), (15, 25, 35), (20, 22, 40)
    const encoded = new Uint8Array([10, 20, 30, 5, 5, 5, 5, 253, 5]);
    const decoded = unfilterPredictor(encoded, 3, 1, 3, 2);
    expect(Array.from(decoded)).toEqual([10, 20, 30, 15, 25, 35, 20, 22, 40]);
  });

  it('decodes PNG predictor row filters (None, Sub, Up, Average, Paeth)', () => {
    // 2x2 grayscale (components=1)
    // Row 0 (None): [10, 30]
    // Row 1 (Sub):  [20, +15 -> 35]
    const subData = new Uint8Array([0, 10, 30, 1, 20, 15]);
    expect(Array.from(unfilterPredictor(subData, 2, 2, 1, 12))).toEqual([10, 30, 20, 35]);

    // Row 1 (Up): [5 -> 15, 2 -> 32]
    const upData = new Uint8Array([0, 10, 30, 2, 5, 2]);
    expect(Array.from(unfilterPredictor(upData, 2, 2, 1, 12))).toEqual([10, 30, 15, 32]);

    // Row 1 (Average): x=0 -> raw+(0+10)/2=15; x=1 -> raw+floor((15+30)/2)=raw+22
    const avgData = new Uint8Array([0, 10, 30, 3, 10, 8]);
    expect(Array.from(unfilterPredictor(avgData, 2, 2, 1, 12))).toEqual([10, 30, 15, 30]);

    // Row 1 (Paeth): x=0 -> up=10; x=1 -> paeth(15, 30, 10)=30
    const paethData = new Uint8Array([0, 10, 30, 4, 5, 2]);
    expect(Array.from(unfilterPredictor(paethData, 2, 2, 1, 12))).toEqual([10, 30, 15, 32]);
  });
});

describe('PDF compression pipeline', () => {
  it('detects visible embedded image, skips SMask, previews quality, and compresses in-place', async () => {
    const codec = createMockCodec();
    const pdfBytes = await createSamplePdfWithImageAndSMask();

    const analysis = await analyzePdfForCompression(pdfBytes, codec);
    // Wait: smaskData (120KB) is larger than mainJpeg (~31KB), so verify only main visible image is extracted
    expect(analysis.images).toHaveLength(1);
    expect(analysis.images[0].width).toBe(400);
    expect(analysis.images[0].height).toBe(300);
    expect(analysis.images[0].hasSMask).toBe(true);
    expect(analysis.totalImageBytes).toBeGreaterThan(20_000);

    // Live preview at low quality vs high quality
    const highPreview = await renderPreviewAtParams(
      analysis.images[0].decodedSource,
      analysis.images[0].originalStreamBytes,
      levelToParams(0.95),
      'images',
      codec,
    );
    const lowPreview = await renderPreviewAtParams(
      analysis.images[0].decodedSource,
      analysis.images[0].originalStreamBytes,
      levelToParams(0.15),
      'images',
      codec,
    );
    expect(lowPreview.compressedBytes).toBeLessThan(highPreview.compressedBytes);
    expect(lowPreview.outputWidth).toBeLessThan(highPreview.outputWidth);

    // Compress toward a smaller target using images strategy
    const targetBytes = Math.round(analysis.originalSize * 0.88);
    const result = await compressPdfToTargetSize(
      pdfBytes,
      analysis,
      'images',
      targetBytes,
      codec,
    );
    expect(result.compressedSize).toBeLessThan(pdfBytes.byteLength);
    expect(result.imagesRecompressed).toBe(1);
    expect(result.passes).toBeGreaterThanOrEqual(1);
    expect(result.passes).toBeLessThanOrEqual(3);

    // Verify compressed PDF is valid and preserves page + /SMask + /DeviceRGB + /DCTDecode
    const reloaded = await PDFDocument.load(result.bytes);
    expect(reloaded.getPageCount()).toBe(1);

    const imgRef = PDFRef.of(
      analysis.images[0].objectNumber,
      analysis.images[0].generationNumber,
    );
    const replaced = reloaded.context.lookup(imgRef);
    expect(replaced).toBeInstanceOf(PDFRawStream);
    const stream = replaced as PDFRawStream;
    expect(stream.dict.lookup(PDFName.of('Filter'))).toBe(PDFName.of('DCTDecode'));
    expect(stream.dict.lookup(PDFName.of('ColorSpace'))).toBe(PDFName.of('DeviceRGB'));
    expect(stream.dict.get(PDFName.of('SMask'))).toBeDefined();
  });
});
