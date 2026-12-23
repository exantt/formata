import { describe, expect, it } from 'vitest';
import {
  PDFDocument,
  PDFHexString,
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
  classifyImageContent,
  compressPdfToTargetSize,
  deflateWithPdfLib,
  levelToParams,
  optimizePdfStructure,
  packGrayscaleBits,
  renderPreviewAtParams,
  solveParamsForTargetSize,
  unfilterPredictor,
  unpackGrayscaleBitsToRgba,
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

function makeColorRgba(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4;
      rgba[o] = (x * 5) & 255;
      rgba[o + 1] = (y * 7) & 255;
      rgba[o + 2] = ((x + y) * 3) & 255;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

function makeLineArtRgba(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isLine = x % 40 === 0 || y % 40 === 0 || (x > 80 && x < 140 && Math.abs(y - x) < 2);
      if (isLine) {
        const o = (y * width + x) * 4;
        rgba[o] = 10;
        rgba[o + 1] = 10;
        rgba[o + 2] = 10;
        rgba[o + 3] = 255;
      }
    }
  }
  return rgba;
}

function createMockCodec(mode: 'photo' | 'lineArt' = 'photo'): PdfImageCodec {
  return {
    async decodeJpeg(_bytes, width, height): Promise<DecodedImageHandle> {
      const rgba = mode === 'lineArt' ? makeLineArtRgba(width, height) : makeColorRgba(width, height);
      return { width, height, data: { kind: 'rgba', width, height, rgba } };
    },
    async fromRgba(rgba, width, height): Promise<DecodedImageHandle> {
      return { width, height, data: { kind: 'rgba', width, height, rgba: new Uint8ClampedArray(rgba) } };
    },
    async getRgba(handle, outWidth, outHeight): Promise<Uint8ClampedArray> {
      const stored = (handle.data as { rgba?: Uint8ClampedArray }).rgba;
      if (stored && outWidth === handle.width && outHeight === handle.height) {
        return new Uint8ClampedArray(stored);
      }
      if (mode === 'lineArt') {
        return makeLineArtRgba(outWidth, outHeight);
      }
      return makeColorRgba(outWidth, outHeight);
    },
    async rgbaToPreviewBlob(_rgba, _width, _height): Promise<Blob> {
      return new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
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
      const rgba = mode === 'lineArt' ? makeLineArtRgba(w, h) : makeColorRgba(w, h);
      return {
        handle: { width: w, height: h, data: { kind: 'page', w, h, rgba } },
        pdfWidth: 595,
        pdfHeight: 842,
      };
    },
  };
}

async function createSamplePdfWithImageAndSMask(opaqueSmask = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Formata Vector Text Header', { x: 48, y: 780, size: 18, font });

  const mainJpeg = makeFakeJpeg(400, 300, 0.98);
  const smaskData = new Uint8Array(400 * 300);
  if (opaqueSmask) {
    smaskData.fill(255);
  } else {
    // Semi-transparent gradient alpha mask so it MUST be preserved
    for (let i = 0; i < smaskData.length; i += 1) {
      smaskData[i] = i % 256;
    }
  }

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
  page.node.set(
    PDFName.of('Resources'),
    doc.context.obj({ Font: page.node.Resources()?.lookup(PDFName.of('Font')), XObject: xObjects }),
  );
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
}

describe('levelToParams', () => {
  it('produces monotonically increasing quality and scale across [0, 1]', () => {
    let prev = levelToParams(0);
    expect(prev.jpegQuality).toBeGreaterThanOrEqual(0.2);
    expect(prev.imageScale).toBeGreaterThanOrEqual(0.3);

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
    const encoded = new Uint8Array([10, 20, 30, 5, 5, 5, 5, 253, 5]);
    const decoded = unfilterPredictor(encoded, 3, 1, 3, 2);
    expect(Array.from(decoded)).toEqual([10, 20, 30, 15, 25, 35, 20, 22, 40]);
  });

  it('decodes PNG predictor row filters (None, Sub, Up, Average, Paeth)', () => {
    const subData = new Uint8Array([0, 10, 30, 1, 20, 15]);
    expect(Array.from(unfilterPredictor(subData, 2, 2, 1, 12))).toEqual([10, 30, 20, 35]);

    const upData = new Uint8Array([0, 10, 30, 2, 5, 2]);
    expect(Array.from(unfilterPredictor(upData, 2, 2, 1, 12))).toEqual([10, 30, 15, 32]);

    const avgData = new Uint8Array([0, 10, 30, 3, 10, 8]);
    expect(Array.from(unfilterPredictor(avgData, 2, 2, 1, 12))).toEqual([10, 30, 15, 30]);

    const paethData = new Uint8Array([0, 10, 30, 4, 5, 2]);
    expect(Array.from(unfilterPredictor(paethData, 2, 2, 1, 12))).toEqual([10, 30, 15, 32]);
  });
});

describe('classifyImageContent & grayscale bit packing', () => {
  it('classifies B&W line art, grayscale photo, and color photo accurately', () => {
    expect(classifyImageContent(makeLineArtRgba(200, 200), 200, 200)).toBe('lineArt');
    expect(classifyImageContent(makeColorRgba(200, 200), 200, 200)).toBe('photo');

    const grayPhoto = new Uint8ClampedArray(100 * 100 * 4);
    for (let i = 0; i < 100 * 100; i += 1) {
      const g = 80 + (i % 100);
      grayPhoto[i * 4] = g;
      grayPhoto[i * 4 + 1] = g;
      grayPhoto[i * 4 + 2] = g;
      grayPhoto[i * 4 + 3] = 255;
    }
    expect(classifyImageContent(grayPhoto, 100, 100)).toBe('grayscalePhoto');
  });

  it('round-trips packGrayscaleBits and unpackGrayscaleBitsToRgba for 1/2/4/8 bpc with odd width', () => {
    const w = 13;
    const h = 5;
    const rgba = makeLineArtRgba(w, h);
    for (const bpc of [1, 2, 4, 8] as const) {
      const packed = packGrayscaleBits(rgba, w, h, bpc);
      expect(packed.length).toBe(h * Math.ceil((w * bpc) / 8));
      const unpacked = unpackGrayscaleBitsToRgba(packed, w, h, bpc);
      expect(unpacked.length).toBe(w * h * 4);
      // Black pixel (0,0) and white pixel (1,1) must stay crisp
      expect(unpacked[0]).toBe(0);
      expect(unpacked[(1 * w + 1) * 4]).toBe(255);
    }
  });
});

describe('optimizePdfStructure', () => {
  it('strips garbage orphans, metadata, StructTreeRoot, duplicate streams, and opaque SMask', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    page.drawText('Preserved Technical Text', { x: 48, y: 780, size: 16, font });

    // Unreferenced 150 KB garbage object
    const garbage = new Uint8Array(150_000).fill(77);
    doc.context.register(PDFRawStream.of(doc.context.obj({ Length: garbage.length }), garbage));

    // Attach bloated XMP Metadata & StructTreeRoot on catalog
    const metaBytes = new Uint8Array(20_000).fill(32);
    const metaRef = doc.context.register(
      PDFRawStream.of(doc.context.obj({ Type: PDFName.of('Metadata'), Length: metaBytes.length }), metaBytes),
    );
    doc.catalog.set(PDFName.of('Metadata'), metaRef);
    doc.catalog.set(PDFName.of('StructTreeRoot'), doc.context.obj({ Type: PDFName.of('StructTreeRoot') }));

    // Duplicate 8 KB streams referenced in Resources/XObject
    const dupBytes = new Uint8Array(8_000);
    for (let i = 0; i < dupBytes.length; i += 1) dupBytes[i] = (i * 19) & 255;
    const dup1 = doc.context.register(PDFRawStream.of(doc.context.obj({ Length: dupBytes.length }), dupBytes));
    const dup2 = doc.context.register(PDFRawStream.of(doc.context.obj({ Length: dupBytes.length }), dupBytes.slice()));

    // Opaque 8-bit SMask on an image
    const smaskBytes = new Uint8Array(64 * 64).fill(255);
    const smaskRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          Type: PDFName.of('XObject'),
          Subtype: PDFName.of('Image'),
          Width: 64,
          Height: 64,
          ColorSpace: PDFName.of('DeviceGray'),
          BitsPerComponent: 8,
          Length: smaskBytes.length,
        }),
        smaskBytes,
      ),
    );
    const imgBytes = makeFakeJpeg(64, 64, 0.8);
    const imgRef = doc.context.register(
      PDFRawStream.of(
        doc.context.obj({
          Type: PDFName.of('XObject'),
          Subtype: PDFName.of('Image'),
          Width: 64,
          Height: 64,
          ColorSpace: PDFName.of('DeviceRGB'),
          BitsPerComponent: 8,
          Filter: PDFName.of('DCTDecode'),
          Length: imgBytes.length,
          SMask: smaskRef,
        }),
        imgBytes,
      ),
    );

    page.node.set(
      PDFName.of('Resources'),
      doc.context.obj({
        Font: page.node.Resources()?.lookup(PDFName.of('Font')),
        XObject: doc.context.obj({ ImA: imgRef, S1: dup1, S2: dup2 }),
      }),
    );

    const rawBytes = new Uint8Array(await doc.save({ useObjectStreams: false }));
    const opt = await optimizePdfStructure(rawBytes);

    expect(opt.savedBytes).toBeGreaterThan(165_000);
    expect(opt.bytes.byteLength).toBeLessThan(20_000);

    const check = await PDFDocument.load(opt.bytes);
    expect(check.getPageCount()).toBe(1);
    expect(check.catalog.get(PDFName.of('Metadata'))).toBeUndefined();
    expect(check.catalog.get(PDFName.of('StructTreeRoot'))).toBeUndefined();
  });
});

describe('PDF compression pipeline', () => {
  it('detects visible embedded image, preserves non-opaque SMask, previews, and compresses in-place', async () => {
    const codec = createMockCodec('photo');
    const pdfBytes = await createSamplePdfWithImageAndSMask(false);

    const analysis = await analyzePdfForCompression(pdfBytes, codec);
    expect(analysis.images).toHaveLength(1);
    expect(analysis.images[0].width).toBe(400);
    expect(analysis.images[0].height).toBe(300);
    expect(analysis.images[0].hasSMask).toBe(true);
    expect(analysis.images[0].contentKind).toBe('photo');
    expect(analysis.totalImageBytes).toBeGreaterThan(20_000);

    const highPreview = await renderPreviewAtParams(
      analysis.images[0].decodedSource,
      analysis.images[0].originalStreamBytes,
      levelToParams(0.95),
      'images',
      codec,
      analysis.images[0].contentKind,
    );
    const lowPreview = await renderPreviewAtParams(
      analysis.images[0].decodedSource,
      analysis.images[0].originalStreamBytes,
      levelToParams(0.1),
      'images',
      codec,
      analysis.images[0].contentKind,
    );
    expect(lowPreview.compressedBytes).toBeLessThan(highPreview.compressedBytes);
    expect(lowPreview.outputWidth).toBeLessThan(highPreview.outputWidth);

    const targetBytes = Math.round(analysis.optimizedBaseSize * 0.85);
    const result = await compressPdfToTargetSize(
      pdfBytes,
      analysis,
      'images',
      targetBytes,
      codec,
    );
    expect(result.compressedSize).toBeLessThan(pdfBytes.byteLength);
    expect(result.imagesRecompressed).toBe(1);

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

  it('extracts Indexed 4-bit line-art images and compresses them to crisp DeviceGray FlateDecode', async () => {
    const codec = createMockCodec('lineArt');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    page.drawText('Circuit Schematic Lab', { x: 48, y: 780, size: 16, font });

    // 200x200 4-bit Indexed B&W image with 16-entry RGB palette (48 bytes)
    const w = 200;
    const h = 200;
    const rawIndices = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        rawIndices[y * w + x] = x % 40 === 0 || y % 40 === 0 ? 0 : 15;
      }
    }
    const packed4 = new Uint8Array(h * Math.ceil((w * 4) / 8));
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = rawIndices[y * w + x] & 0x0f;
        const bIdx = y * (w / 2) + (x >> 1);
        packed4[bIdx] |= (x & 1) === 0 ? idx << 4 : idx;
      }
    }
    const paletteHexBytes: string[] = [];
    for (let i = 0; i < 16; i += 1) {
      const v = Math.round((i / 15) * 255)
        .toString(16)
        .padStart(2, '0');
      paletteHexBytes.push(v, v, v);
    }

    // Store uncompressed so stream > 1024 bytes and gets compressed crisply to 1-bit/2-bit/4-bit Flate
    const indexedCs = doc.context.obj([
      PDFName.of('Indexed'),
      PDFName.of('DeviceRGB'),
      15,
      PDFHexString.of(paletteHexBytes.join('')),
    ]);
    const imgDict = doc.context.obj({
      Type: PDFName.of('XObject'),
      Subtype: PDFName.of('Image'),
      Width: w,
      Height: h,
      ColorSpace: indexedCs,
      BitsPerComponent: 4,
      Length: packed4.byteLength,
    });
    const imgRef = doc.context.register(PDFRawStream.of(imgDict, packed4));
    page.node.set(
      PDFName.of('Resources'),
      doc.context.obj({
        Font: page.node.Resources()?.lookup(PDFName.of('Font')),
        XObject: doc.context.obj({ Diagram1: imgRef }),
      }),
    );

    const pdfBytes = new Uint8Array(await doc.save({ useObjectStreams: false }));
    const analysis = await analyzePdfForCompression(pdfBytes, codec);

    expect(analysis.images).toHaveLength(1);
    expect(analysis.images[0].contentKind).toBe('lineArt');

    const result = await compressPdfToTargetSize(
      pdfBytes,
      analysis,
      'images',
      Math.round(analysis.bounds.images.minBytes * 1.1),
      codec,
    );
    expect(result.compressedSize).toBeLessThan(pdfBytes.byteLength * 0.35);

    const reloaded = await PDFDocument.load(result.bytes);
    const replaced = reloaded.context.lookup(
      PDFRef.of(analysis.images[0].objectNumber, analysis.images[0].generationNumber),
    ) as PDFRawStream;
    expect(replaced.dict.lookup(PDFName.of('Filter'))).toBe(PDFName.of('FlateDecode'));
    expect(replaced.dict.lookup(PDFName.of('ColorSpace'))).toBe(PDFName.of('DeviceGray'));
    expect(deflateWithPdfLib(new Uint8Array(100)).length).toBeGreaterThan(0);
  });
});
