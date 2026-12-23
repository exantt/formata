import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
} from 'pdf-lib';
import { getPdfJs } from './pdfEngine';

export type CompressionStrategy = 'images' | 'rasterize';

export interface CompressionParams {
  level: number;
  jpegQuality: number;
  imageScale: number;
  rasterDpiScale: number;
}

export interface DecodedImageHandle {
  width: number;
  height: number;
  data: unknown;
  dispose?: () => void;
}

export interface EncodedJpegResult {
  bytes: Uint8Array;
  blob: Blob;
  width: number;
  height: number;
}

export interface PdfImageCodec {
  decodeJpeg(bytes: Uint8Array, width: number, height: number): Promise<DecodedImageHandle>;
  fromRgba(rgba: Uint8ClampedArray, width: number, height: number): Promise<DecodedImageHandle>;
  encodeJpeg(
    handle: DecodedImageHandle,
    outWidth: number,
    outHeight: number,
    quality: number,
  ): Promise<EncodedJpegResult>;
  encodeOriginalPreview(handle: DecodedImageHandle): Promise<Blob>;
  renderPdfPage(
    pdfBytes: Uint8Array,
    pageNumber: number,
    scale: number,
  ): Promise<{ handle: DecodedImageHandle; pdfWidth: number; pdfHeight: number }>;
  getPdfPageDimensions?(
    pdfBytes: Uint8Array,
  ): Promise<Array<{ width: number; height: number }>>;
}

export interface ExtractedPdfImage {
  id: string;
  objectNumber: number;
  generationNumber: number;
  width: number;
  height: number;
  originalStreamBytes: number;
  filterType: 'dct' | 'flate' | 'raw';
  components: 1 | 3;
  hasSMask: boolean;
  decodedSource: DecodedImageHandle;
}

export interface CalibrationPoint {
  level: number;
  estimatedBytes: number;
  params: CompressionParams;
}

export interface StrategyBounds {
  minBytes: number;
  maxBytes: number;
  canCompress: boolean;
}

export interface PdfCompressionAnalysis {
  originalSize: number;
  pageCount: number;
  images: ExtractedPdfImage[];
  totalImageBytes: number;
  structuralBaseBytes: number;
  defaultStrategy: CompressionStrategy;
  curves: Record<CompressionStrategy, CalibrationPoint[]>;
  bounds: Record<CompressionStrategy, StrategyBounds>;
  rasterPreviewSource: DecodedImageHandle | null;
}

export interface PreviewRenderResult {
  compressedBlob: Blob;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
  originalBytes: number;
  compressedBytes: number;
  jpegQuality: number;
  imageScale: number;
}

export interface PdfCompressProgress {
  stage: 'preparing' | 'compressing' | 'refining' | 'saving';
  pass: number;
  done: number;
  total: number;
}

export interface PdfCompressResult {
  bytes: Uint8Array;
  originalSize: number;
  compressedSize: number;
  targetBytes: number;
  strategy: CompressionStrategy;
  params: CompressionParams;
  imagesRecompressed: number;
  passes: number;
  hitTarget: boolean;
}

const ANCHOR_LEVELS = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0] as const;
const RASTER_BASE_SCALE = 1.8;
const MIN_IMAGE_DIM = 32;
const MIN_IMAGE_STREAM_BYTES = 2048;
const MIN_RESIZED_DIM = 96;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function levelToParams(rawLevel: number): CompressionParams {
  const level = clamp(rawLevel, 0, 1);

  let jpegQuality: number;
  let imageScale: number;

  if (level >= 0.65) {
    const t = (level - 0.65) / 0.35;
    imageScale = 1.0;
    jpegQuality = lerp(0.68, 0.92, t);
  } else if (level >= 0.3) {
    const t = (level - 0.3) / 0.35;
    imageScale = lerp(0.62, 1.0, t);
    jpegQuality = lerp(0.45, 0.68, t);
  } else {
    const t = level / 0.3;
    imageScale = lerp(0.25, 0.62, t);
    jpegQuality = lerp(0.2, 0.45, t);
  }

  const rasterDpiScale = lerp(0.72, RASTER_BASE_SCALE, level);

  return {
    level: Number(level.toFixed(4)),
    jpegQuality: Number(clamp(jpegQuality, 0.18, 0.92).toFixed(3)),
    imageScale: Number(clamp(imageScale, 0.25, 1.0).toFixed(3)),
    rasterDpiScale: Number(clamp(rasterDpiScale, 0.7, 2.0).toFixed(3)),
  };
}

export function computeScaledDimensions(
  origWidth: number,
  origHeight: number,
  scale: number,
): { width: number; height: number } {
  const safeScale = clamp(scale, 0.1, 1.0);
  if (safeScale >= 0.999) {
    return {
      width: Math.max(1, Math.round(origWidth)),
      height: Math.max(1, Math.round(origHeight)),
    };
  }

  const rawW = origWidth * safeScale;
  const rawH = origHeight * safeScale;
  const minW = Math.min(origWidth, MIN_RESIZED_DIM);
  const minH = Math.min(origHeight, MIN_RESIZED_DIM);

  let finalW = Math.round(rawW);
  let finalH = Math.round(rawH);

  if (finalW < minW || finalH < minH) {
    const boost = Math.max(minW / Math.max(1, rawW), minH / Math.max(1, rawH));
    finalW = Math.min(origWidth, Math.round(rawW * boost));
    finalH = Math.min(origHeight, Math.round(rawH * boost));
  }

  return {
    width: Math.max(1, finalW),
    height: Math.max(1, finalH),
  };
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes PDF Flate/LZW predictor-filtered pixel bytes (TIFF Predictor 2 and PNG Predictors 10..15).
 */
export function unfilterPredictor(
  data: Uint8Array,
  width: number,
  height: number,
  components: number,
  predictor: number,
): Uint8Array {
  const rowBytes = width * components;
  if (predictor <= 1) {
    return data;
  }

  if (predictor === 2) {
    const out = new Uint8Array(height * rowBytes);
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * rowBytes;
      for (let x = 0; x < rowBytes; x += 1) {
        const srcIdx = rowOffset + x;
        const val = srcIdx < data.length ? data[srcIdx] : 0;
        const left = x >= components ? out[srcIdx - components] : 0;
        out[srcIdx] = (val + left) & 0xff;
      }
    }
    return out;
  }

  if (predictor >= 10 && predictor <= 15) {
    const bpp = components;
    const stride = rowBytes + 1;
    const out = new Uint8Array(height * rowBytes);

    for (let y = 0; y < height; y += 1) {
      const srcRowStart = y * stride;
      if (srcRowStart >= data.length) break;
      const filterType = data[srcRowStart];
      const dstRowStart = y * rowBytes;
      const prevRowStart = (y - 1) * rowBytes;

      for (let x = 0; x < rowBytes; x += 1) {
        const raw = srcRowStart + 1 + x < data.length ? data[srcRowStart + 1 + x] : 0;
        const left = x >= bpp ? out[dstRowStart + x - bpp] : 0;
        const up = y > 0 ? out[prevRowStart + x] : 0;
        const upLeft = y > 0 && x >= bpp ? out[prevRowStart + x - bpp] : 0;

        let val: number;
        switch (filterType) {
          case 0:
            val = raw;
            break;
          case 1:
            val = (raw + left) & 0xff;
            break;
          case 2:
            val = (raw + up) & 0xff;
            break;
          case 3:
            val = (raw + ((left + up) >> 1)) & 0xff;
            break;
          case 4:
            val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
            break;
          default:
            val = raw;
            break;
        }
        out[dstRowStart + x] = val;
      }
    }
    return out;
  }

  return data;
}

function samplesToRgba(
  samples: Uint8Array,
  width: number,
  height: number,
  components: 1 | 3,
): Uint8ClampedArray | null {
  const pixelCount = width * height;
  if (samples.length < pixelCount * components) {
    return null;
  }
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  if (components === 3) {
    for (let i = 0; i < pixelCount; i += 1) {
      const si = i * 3;
      const di = i * 4;
      rgba[di] = samples[si];
      rgba[di + 1] = samples[si + 1];
      rgba[di + 2] = samples[si + 2];
      rgba[di + 3] = 255;
    }
  } else {
    for (let i = 0; i < pixelCount; i += 1) {
      const g = samples[i];
      const di = i * 4;
      rgba[di] = g;
      rgba[di + 1] = g;
      rgba[di + 2] = g;
      rgba[di + 3] = 255;
    }
  }
  return rgba;
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality?: number,
): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to encode canvas image'));
        }
      },
      mime,
      quality,
    );
  });
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function drawResizedCanvas(
  source: HTMLCanvasElement,
  outWidth: number,
  outHeight: number,
): HTMLCanvasElement {
  const targetW = Math.max(1, Math.round(outWidth));
  const targetH = Math.max(1, Math.round(outHeight));

  if (source.width === targetW && source.height === targetH) {
    return source;
  }

  // Multi-step halving avoids aliasing when aggressively downscaling large photos
  let current: HTMLCanvasElement = source;
  let curW = source.width;
  let curH = source.height;

  while (curW * 0.5 > targetW && curH * 0.5 > targetH) {
    const stepW = Math.max(targetW, Math.round(curW * 0.5));
    const stepH = Math.max(targetH, Math.round(curH * 0.5));
    const stepCanvas = createCanvas(stepW, stepH);
    const stepCtx = stepCanvas.getContext('2d');
    if (!stepCtx) break;
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    stepCtx.fillStyle = '#FFFFFF';
    stepCtx.fillRect(0, 0, stepW, stepH);
    stepCtx.drawImage(current, 0, 0, stepW, stepH);
    current = stepCanvas;
    curW = stepW;
    curH = stepH;
  }

  const outCanvas = createCanvas(targetW, targetH);
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) {
    throw new Error('Canvas 2D is unavailable');
  }
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.fillStyle = '#FFFFFF';
  outCtx.fillRect(0, 0, targetW, targetH);
  outCtx.drawImage(current, 0, 0, targetW, targetH);
  return outCanvas;
}

export function createBrowserPdfImageCodec(): PdfImageCodec {
  return {
    async decodeJpeg(bytes, width, height) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: 'image/jpeg' });

      if (typeof createImageBitmap === 'function') {
        try {
          const bitmap = await createImageBitmap(blob);
          const canvas = createCanvas(bitmap.width || width, bitmap.height || height);
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            bitmap.close();
            throw new Error('Canvas 2D is unavailable');
          }
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          return {
            width: canvas.width,
            height: canvas.height,
            data: canvas,
            dispose: () => {
              canvas.width = 0;
              canvas.height = 0;
            },
          };
        } catch {
          // Fallback to HTMLImageElement below
        }
      }

      const url = URL.createObjectURL(blob);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Failed to decode embedded JPEG'));
          el.src = url;
        });
        const canvas = createCanvas(img.naturalWidth || width, img.naturalHeight || height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D is unavailable');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        return {
          width: canvas.width,
          height: canvas.height,
          data: canvas,
          dispose: () => {
            canvas.width = 0;
            canvas.height = 0;
          },
        };
      } finally {
        URL.revokeObjectURL(url);
      }
    },

    async fromRgba(rgba, width, height) {
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D is unavailable');
      const clamped = new Uint8ClampedArray(rgba.byteLength);
      clamped.set(rgba);
      const imageData = new ImageData(clamped, width, height);
      ctx.putImageData(imageData, 0, 0);
      return {
        width: canvas.width,
        height: canvas.height,
        data: canvas,
        dispose: () => {
          canvas.width = 0;
          canvas.height = 0;
        },
      };
    },

    async encodeJpeg(handle, outWidth, outHeight, quality) {
      const src = handle.data as HTMLCanvasElement;
      const resized = drawResizedCanvas(src, outWidth, outHeight);
      const blob = await canvasToBlob(resized, 'image/jpeg', clamp(quality, 0.1, 0.96));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return {
        bytes,
        blob,
        width: resized.width,
        height: resized.height,
      };
    },

    async encodeOriginalPreview(handle) {
      const src = handle.data as HTMLCanvasElement;
      return canvasToBlob(src, 'image/png');
    },

    async renderPdfPage(pdfBytes, pageNumber, scale) {
      const pdfjsLib = await getPdfJs();
      const loadingTask = pdfjsLib.getDocument({
        data: pdfBytes.slice(),
        useWorkerFetch: false,
      });
      const pdf = await loadingTask.promise;
      try {
        const page = await pdf.getPage(clamp(pageNumber, 1, pdf.numPages));
        const baseViewport = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale });
        const canvas = createCanvas(viewport.width, viewport.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas 2D is unavailable');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({
          canvasContext: ctx,
          viewport,
          canvas,
        }).promise;
        return {
          handle: {
            width: canvas.width,
            height: canvas.height,
            data: canvas,
            dispose: () => {
              canvas.width = 0;
              canvas.height = 0;
            },
          },
          pdfWidth: baseViewport.width,
          pdfHeight: baseViewport.height,
        };
      } finally {
        await pdf.destroy();
      }
    },
  };
}

function refKey(ref: PDFRef): string {
  return `${ref.objectNumber}_${ref.generationNumber}`;
}

function isDefaultDecodeArray(decodeObj: unknown): boolean {
  if (!(decodeObj instanceof PDFArray)) return true;
  if (decodeObj.size() === 0 || decodeObj.size() % 2 !== 0) return false;
  for (let i = 0; i < decodeObj.size(); i += 2) {
    const a = decodeObj.lookup(i);
    const b = decodeObj.lookup(i + 1);
    const av = a instanceof PDFNumber ? a.asNumber() : NaN;
    const bv = b instanceof PDFNumber ? b.asNumber() : NaN;
    if (av !== 0 || bv !== 1) return false;
  }
  return true;
}

function resolveColorComponents(
  pdfDoc: PDFDocument,
  dict: PDFDict,
): 1 | 3 | null {
  const cs = dict.lookup(PDFName.of('ColorSpace'));
  if (!cs) return null;
  if (cs instanceof PDFName) {
    if (cs === PDFName.of('DeviceRGB')) return 3;
    if (cs === PDFName.of('DeviceGray')) return 1;
    return null;
  }
  if (cs instanceof PDFArray && cs.size() >= 2) {
    const kind = cs.lookup(0);
    if (kind === PDFName.of('ICCBased')) {
      const profile = cs.lookup(1);
      if (profile instanceof PDFRawStream) {
        const nObj = profile.dict.lookup(PDFName.of('N'));
        if (nObj instanceof PDFNumber) {
          const n = nObj.asNumber();
          if (n === 3) return 3;
          if (n === 1) return 1;
        }
      } else if (profile instanceof PDFRef) {
        const resolved = pdfDoc.context.lookup(profile);
        if (resolved instanceof PDFRawStream) {
          const nObj = resolved.dict.lookup(PDFName.of('N'));
          if (nObj instanceof PDFNumber) {
            const n = nObj.asNumber();
            if (n === 3) return 3;
            if (n === 1) return 1;
          }
        }
      }
    }
  }
  return null;
}

function resolveSingleFilter(dict: PDFDict): 'dct' | 'flate' | 'raw' | null {
  const filterObj = dict.lookup(PDFName.of('Filter'));
  if (!filterObj) return 'raw';

  let nameObj: PDFName | null = null;
  if (filterObj instanceof PDFName) {
    nameObj = filterObj;
  } else if (filterObj instanceof PDFArray && filterObj.size() === 1) {
    const first = filterObj.lookup(0);
    if (first instanceof PDFName) {
      nameObj = first;
    }
  } else {
    return null;
  }

  if (nameObj === PDFName.of('DCTDecode')) return 'dct';
  if (nameObj === PDFName.of('FlateDecode')) return 'flate';
  return null;
}

function getPredictorFromDecodeParms(dict: PDFDict): number {
  const parms = dict.lookup(PDFName.of('DecodeParms'));
  if (!parms) return 1;

  let parmsDict: PDFDict | null = null;
  if (parms instanceof PDFDict) {
    parmsDict = parms;
  } else if (parms instanceof PDFArray && parms.size() >= 1) {
    const first = parms.lookup(0);
    if (first instanceof PDFDict) {
      parmsDict = first;
    }
  }
  if (!parmsDict) return 1;

  const predObj = parmsDict.lookup(PDFName.of('Predictor'));
  return predObj instanceof PDFNumber ? predObj.asNumber() : 1;
}

async function extractRecompressibleImages(
  pdfDoc: PDFDocument,
  codec: PdfImageCodec,
): Promise<ExtractedPdfImage[]> {
  const indirectObjects = pdfDoc.context.enumerateIndirectObjects();
  const maskedRefs = new Set<string>();

  // Pass 1: collect all indirect refs referenced as /SMask or /Mask so we never corrupt alpha channels
  for (const [, obj] of indirectObjects) {
    const dict =
      obj instanceof PDFRawStream ? obj.dict : obj instanceof PDFDict ? obj : null;
    if (!dict) continue;
    const smask = dict.get(PDFName.of('SMask'));
    if (smask instanceof PDFRef) maskedRefs.add(refKey(smask));
    const mask = dict.get(PDFName.of('Mask'));
    if (mask instanceof PDFRef) maskedRefs.add(refKey(mask));
  }

  const images: ExtractedPdfImage[] = [];

  // Pass 2: inspect and decode eligible raster Image XObjects
  for (const [ref, obj] of indirectObjects) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    if (dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    if (maskedRefs.has(refKey(ref))) continue;

    // Skip stencil image masks and color-key / array masks
    const imageMask = dict.lookup(PDFName.of('ImageMask'));
    if (imageMask instanceof PDFBool && imageMask.asBoolean()) continue;
    if (dict.get(PDFName.of('Mask'))) continue;

    // Skip non-default /Decode arrays
    if (!isDefaultDecodeArray(dict.lookup(PDFName.of('Decode')))) continue;

    const widthObj = dict.lookup(PDFName.of('Width'));
    const heightObj = dict.lookup(PDFName.of('Height'));
    if (!(widthObj instanceof PDFNumber) || !(heightObj instanceof PDFNumber)) continue;
    const width = Math.round(widthObj.asNumber());
    const height = Math.round(heightObj.asNumber());
    const originalStreamBytes = obj.contents.byteLength;

    if (
      width < MIN_IMAGE_DIM ||
      height < MIN_IMAGE_DIM ||
      originalStreamBytes < MIN_IMAGE_STREAM_BYTES
    ) {
      continue;
    }

    const bpcObj = dict.lookup(PDFName.of('BitsPerComponent'));
    const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
    if (bpc !== 8) continue;

    const components = resolveColorComponents(pdfDoc, dict);
    if (!components) continue;

    const filterType = resolveSingleFilter(dict);
    if (!filterType) continue;

    try {
      let decodedSource: DecodedImageHandle;
      if (filterType === 'dct') {
        decodedSource = await codec.decodeJpeg(obj.contents, width, height);
      } else {
        const rawDecoded =
          filterType === 'flate'
            ? decodePDFRawStream(obj).decode()
            : obj.contents;
        const predictor = filterType === 'flate' ? getPredictorFromDecodeParms(dict) : 1;
        const unfiltered = unfilterPredictor(rawDecoded, width, height, components, predictor);
        const rgba = samplesToRgba(unfiltered, width, height, components);
        if (!rgba) continue;
        decodedSource = await codec.fromRgba(rgba, width, height);
      }

      images.push({
        id: refKey(ref),
        objectNumber: ref.objectNumber,
        generationNumber: ref.generationNumber,
        width: decodedSource.width || width,
        height: decodedSource.height || height,
        originalStreamBytes,
        filterType,
        components,
        hasSMask: Boolean(dict.get(PDFName.of('SMask'))),
        decodedSource,
      });
    } catch {
      // Skip exotic or corrupted individual image streams safely
    }
  }

  // Sort by visual significance: prioritize meaningful photos/screenshots >= 64x64, then byte size desc
  images.sort((a, b) => {
    const aLarge = a.width >= 64 && a.height >= 64 ? 1 : 0;
    const bLarge = b.width >= 64 && b.height >= 64 ? 1 : 0;
    if (aLarge !== bLarge) return bLarge - aLarge;
    return b.originalStreamBytes - a.originalStreamBytes;
  });

  return images;
}

function enforceMonotonicCurve(points: CalibrationPoint[]): CalibrationPoint[] {
  const sorted = [...points].sort((a, b) => a.level - b.level);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].estimatedBytes < sorted[i - 1].estimatedBytes) {
      sorted[i] = {
        ...sorted[i],
        estimatedBytes: sorted[i - 1].estimatedBytes,
      };
    }
  }
  return sorted;
}

function buildBoundsFromCurve(
  curve: CalibrationPoint[],
  originalSize: number,
): StrategyBounds {
  if (curve.length === 0) {
    return {
      minBytes: originalSize,
      maxBytes: originalSize,
      canCompress: false,
    };
  }
  const minBytes = Math.max(4096, Math.min(curve[0].estimatedBytes, originalSize));
  const maxBytes = Math.max(minBytes, Math.min(curve[curve.length - 1].estimatedBytes, originalSize));
  const canCompress = minBytes < originalSize * 0.96 && maxBytes > minBytes;
  return {
    minBytes: Math.round(minBytes),
    maxBytes: Math.round(maxBytes),
    canCompress,
  };
}

async function calibrateImagesCurve(
  originalSize: number,
  images: ExtractedPdfImage[],
  totalImageBytes: number,
  structuralBaseBytes: number,
  codec: PdfImageCodec,
): Promise<CalibrationPoint[]> {
  if (images.length === 0 || totalImageBytes <= 0) {
    return ANCHOR_LEVELS.map((level) => ({
      level,
      estimatedBytes: originalSize,
      params: levelToParams(level),
    }));
  }

  const samples = images.slice(0, 4);
  const sampleOrigTotal = samples.reduce((sum, img) => sum + img.originalStreamBytes, 0);
  const points: CalibrationPoint[] = [];

  for (const level of ANCHOR_LEVELS) {
    const params = levelToParams(level);
    let sampleCompressedTotal = 0;
    for (const img of samples) {
      const target = computeScaledDimensions(img.width, img.height, params.imageScale);
      const encoded = await codec.encodeJpeg(
        img.decodedSource,
        target.width,
        target.height,
        params.jpegQuality,
      );
      sampleCompressedTotal += Math.min(encoded.bytes.byteLength, img.originalStreamBytes);
    }
    const ratio = sampleOrigTotal > 0 ? clamp(sampleCompressedTotal / sampleOrigTotal, 0, 1) : 1;
    const rawEstimate = Math.round(structuralBaseBytes * 0.96 + totalImageBytes * ratio);
    const estimatedBytes = clamp(rawEstimate, 4096, originalSize);
    points.push({ level, estimatedBytes, params });
  }

  return enforceMonotonicCurve(points);
}

async function calibrateRasterizeCurve(
  originalSize: number,
  pageCount: number,
  rasterPreviewSource: DecodedImageHandle,
  codec: PdfImageCodec,
): Promise<CalibrationPoint[]> {
  const points: CalibrationPoint[] = [];

  for (const level of ANCHOR_LEVELS) {
    const params = levelToParams(level);
    const relScale = clamp(params.rasterDpiScale / RASTER_BASE_SCALE, 0.25, 1.0);
    const target = computeScaledDimensions(
      rasterPreviewSource.width,
      rasterPreviewSource.height,
      relScale,
    );
    const encoded = await codec.encodeJpeg(
      rasterPreviewSource,
      target.width,
      target.height,
      params.jpegQuality,
    );
    const rawEstimate = Math.round(encoded.bytes.byteLength * Math.max(1, pageCount) * 1.03 + 4096);
    const estimatedBytes = clamp(rawEstimate, 4096, originalSize);
    points.push({ level, estimatedBytes, params });
  }

  return enforceMonotonicCurve(points);
}

/**
 * Pure inverse solver mapping a desired target file size back to optimal compression parameters
 * using piecewise-linear interpolation over the calibrated curve.
 */
export function solveParamsForTargetSize(
  curve: CalibrationPoint[],
  targetBytes: number,
): { params: CompressionParams; estimatedBytes: number } {
  if (curve.length === 0) {
    return { params: levelToParams(0.6), estimatedBytes: Math.round(targetBytes) };
  }
  const sorted = enforceMonotonicCurve(curve);
  const minPt = sorted[0];
  const maxPt = sorted[sorted.length - 1];

  if (targetBytes <= minPt.estimatedBytes) {
    return { params: minPt.params, estimatedBytes: minPt.estimatedBytes };
  }
  if (targetBytes >= maxPt.estimatedBytes) {
    return { params: maxPt.params, estimatedBytes: maxPt.estimatedBytes };
  }

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (targetBytes <= curr.estimatedBytes) {
      const span = curr.estimatedBytes - prev.estimatedBytes;
      const t = span > 0 ? clamp((targetBytes - prev.estimatedBytes) / span, 0, 1) : 0;
      const interpLevel = lerp(prev.level, curr.level, t);
      return {
        params: levelToParams(interpLevel),
        estimatedBytes: Math.round(targetBytes),
      };
    }
  }

  return { params: maxPt.params, estimatedBytes: maxPt.estimatedBytes };
}

export async function ensureRasterizeCalibration(
  pdfBytes: Uint8Array,
  analysis: PdfCompressionAnalysis,
  codec: PdfImageCodec = createBrowserPdfImageCodec(),
): Promise<PdfCompressionAnalysis> {
  if (analysis.rasterPreviewSource && analysis.curves.rasterize.length > 0) {
    return analysis;
  }

  const rendered = await codec.renderPdfPage(pdfBytes, 1, RASTER_BASE_SCALE);
  const curve = await calibrateRasterizeCurve(
    analysis.originalSize,
    analysis.pageCount,
    rendered.handle,
    codec,
  );
  const bounds = buildBoundsFromCurve(curve, analysis.originalSize);

  return {
    ...analysis,
    rasterPreviewSource: rendered.handle,
    curves: {
      ...analysis.curves,
      rasterize: curve,
    },
    bounds: {
      ...analysis.bounds,
      rasterize: bounds,
    },
  };
}

export async function analyzePdfForCompression(
  pdfBytes: Uint8Array,
  codec: PdfImageCodec = createBrowserPdfImageCodec(),
): Promise<PdfCompressionAnalysis> {
  const originalSize = pdfBytes.byteLength;
  const pdfDoc = await PDFDocument.load(pdfBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const pageCount = Math.max(1, pdfDoc.getPageCount());
  const images = await extractRecompressibleImages(pdfDoc, codec);
  const totalImageBytes = images.reduce((sum, img) => sum + img.originalStreamBytes, 0);
  const structuralBaseBytes = Math.max(1024, originalSize - totalImageBytes);

  const hasMeaningfulImages = images.length > 0 && totalImageBytes / Math.max(1, originalSize) >= 0.12;
  const defaultStrategy: CompressionStrategy = hasMeaningfulImages ? 'images' : 'rasterize';

  const imagesCurve = await calibrateImagesCurve(
    originalSize,
    images,
    totalImageBytes,
    structuralBaseBytes,
    codec,
  );
  const imagesBounds = buildBoundsFromCurve(imagesCurve, originalSize);

  let rasterPreviewSource: DecodedImageHandle | null = null;
  let rasterizeCurve: CalibrationPoint[] = [];
  let rasterizeBounds: StrategyBounds = {
    minBytes: originalSize,
    maxBytes: originalSize,
    canCompress: false,
  };

  if (defaultStrategy === 'rasterize' || !imagesBounds.canCompress) {
    try {
      const rendered = await codec.renderPdfPage(pdfBytes, 1, RASTER_BASE_SCALE);
      rasterPreviewSource = rendered.handle;
      rasterizeCurve = await calibrateRasterizeCurve(
        originalSize,
        pageCount,
        rasterPreviewSource,
        codec,
      );
      rasterizeBounds = buildBoundsFromCurve(rasterizeCurve, originalSize);
    } catch {
      // Leave rasterize unavailable if page rendering fails in a non-browser runtime
    }
  }

  return {
    originalSize,
    pageCount,
    images,
    totalImageBytes,
    structuralBaseBytes,
    defaultStrategy: imagesBounds.canCompress && hasMeaningfulImages ? 'images' : 'rasterize',
    curves: {
      images: imagesCurve,
      rasterize: rasterizeCurve,
    },
    bounds: {
      images: imagesBounds,
      rasterize: rasterizeBounds,
    },
    rasterPreviewSource,
  };
}

export async function renderOriginalPreviewBlob(
  handle: DecodedImageHandle,
  codec: PdfImageCodec = createBrowserPdfImageCodec(),
): Promise<Blob> {
  return codec.encodeOriginalPreview(handle);
}

export async function renderPreviewAtParams(
  source: DecodedImageHandle,
  originalBytes: number,
  params: CompressionParams,
  strategy: CompressionStrategy,
  codec: PdfImageCodec = createBrowserPdfImageCodec(),
): Promise<PreviewRenderResult> {
  const effectiveScale =
    strategy === 'rasterize'
      ? clamp(params.rasterDpiScale / RASTER_BASE_SCALE, 0.25, 1.0)
      : params.imageScale;

  const target = computeScaledDimensions(source.width, source.height, effectiveScale);
  const encoded = await codec.encodeJpeg(source, target.width, target.height, params.jpegQuality);

  return {
    compressedBlob: encoded.blob,
    originalWidth: source.width,
    originalHeight: source.height,
    outputWidth: encoded.width,
    outputHeight: encoded.height,
    originalBytes,
    compressedBytes: encoded.bytes.byteLength,
    jpegQuality: params.jpegQuality,
    imageScale: Number(effectiveScale.toFixed(3)),
  };
}

async function buildCompressedPdfWithImages(
  originalBytes: Uint8Array,
  images: ExtractedPdfImage[],
  params: CompressionParams,
  codec: PdfImageCodec,
  pass: number,
  onProgress?: (progress: PdfCompressProgress) => void,
): Promise<{ bytes: Uint8Array; imagesRecompressed: number }> {
  const pdfDoc = await PDFDocument.load(originalBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  let imagesRecompressed = 0;

  for (let i = 0; i < images.length; i += 1) {
    const img = images[i];
    onProgress?.({
      stage: pass === 1 ? 'compressing' : 'refining',
      pass,
      done: i,
      total: images.length,
    });

    const target = computeScaledDimensions(img.width, img.height, params.imageScale);
    const encoded = await codec.encodeJpeg(
      img.decodedSource,
      target.width,
      target.height,
      params.jpegQuality,
    );

    if (encoded.bytes.byteLength >= img.originalStreamBytes) {
      continue;
    }

    const ref = PDFRef.of(img.objectNumber, img.generationNumber);
    const existingObj = pdfDoc.context.lookup(ref);
    const existingDict = existingObj instanceof PDFRawStream ? existingObj.dict : null;

    const newDict = pdfDoc.context.obj({
      Type: PDFName.of('XObject'),
      Subtype: PDFName.of('Image'),
      Width: encoded.width,
      Height: encoded.height,
      // Canvas JPEG encoding always produces 3-channel RGB/YCbCr data
      ColorSpace: PDFName.of('DeviceRGB'),
      BitsPerComponent: 8,
      Filter: PDFName.of('DCTDecode'),
      Length: encoded.bytes.byteLength,
    });

    if (existingDict) {
      const smask = existingDict.get(PDFName.of('SMask'));
      if (smask) {
        newDict.set(PDFName.of('SMask'), smask);
      }
    }

    pdfDoc.context.assign(ref, PDFRawStream.of(newDict, encoded.bytes));
    imagesRecompressed += 1;
  }

  onProgress?.({
    stage: 'saving',
    pass,
    done: images.length,
    total: images.length,
  });

  const saved = await pdfDoc.save({
    useObjectStreams: true,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });

  return { bytes: new Uint8Array(saved), imagesRecompressed };
}

async function buildRasterizedPdf(
  originalBytes: Uint8Array,
  pageCount: number,
  params: CompressionParams,
  codec: PdfImageCodec,
  pass: number,
  onProgress?: (progress: PdfCompressProgress) => void,
): Promise<{ bytes: Uint8Array; imagesRecompressed: number }> {
  const outDoc = await PDFDocument.create();

  for (let p = 1; p <= pageCount; p += 1) {
    onProgress?.({
      stage: pass === 1 ? 'compressing' : 'refining',
      pass,
      done: p - 1,
      total: pageCount,
    });

    const rendered = await codec.renderPdfPage(originalBytes, p, params.rasterDpiScale);
    try {
      const encoded = await codec.encodeJpeg(
        rendered.handle,
        rendered.handle.width,
        rendered.handle.height,
        params.jpegQuality,
      );
      const embedded = await outDoc.embedJpg(encoded.bytes);
      const page = outDoc.addPage([rendered.pdfWidth, rendered.pdfHeight]);
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width: rendered.pdfWidth,
        height: rendered.pdfHeight,
      });
    } finally {
      rendered.handle.dispose?.();
    }
  }

  onProgress?.({
    stage: 'saving',
    pass,
    done: pageCount,
    total: pageCount,
  });

  const saved = await outDoc.save({
    useObjectStreams: true,
    addDefaultPage: false,
    updateFieldAppearances: false,
  });

  return { bytes: new Uint8Array(saved), imagesRecompressed: pageCount };
}

export async function compressPdfToTargetSize(
  originalBytes: Uint8Array,
  analysis: PdfCompressionAnalysis,
  strategy: CompressionStrategy,
  targetBytes: number,
  codec: PdfImageCodec = createBrowserPdfImageCodec(),
  onProgress?: (progress: PdfCompressProgress) => void,
): Promise<PdfCompressResult> {
  const safeTarget = Math.max(4096, Math.round(targetBytes));
  const curve = analysis.curves[strategy];
  const initialSolve = solveParamsForTargetSize(curve, safeTarget);

  onProgress?.({
    stage: 'preparing',
    pass: 1,
    done: 0,
    total: strategy === 'images' ? analysis.images.length : analysis.pageCount,
  });

  const runPass = async (params: CompressionParams, pass: number) => {
    if (strategy === 'images') {
      return buildCompressedPdfWithImages(
        originalBytes,
        analysis.images,
        params,
        codec,
        pass,
        onProgress,
      );
    }
    return buildRasterizedPdf(
      originalBytes,
      analysis.pageCount,
      params,
      codec,
      pass,
      onProgress,
    );
  };

  let low = 0.0;
  let high = 1.0;
  let currentParams = initialSolve.params;

  let bestUnderTarget: {
    bytes: Uint8Array;
    params: CompressionParams;
    imagesRecompressed: number;
  } | null = null;

  let smallestOverall: {
    bytes: Uint8Array;
    params: CompressionParams;
    imagesRecompressed: number;
  } | null = null;

  const maxPasses = 3;
  let passesExecuted = 0;

  for (let pass = 1; pass <= maxPasses; pass += 1) {
    passesExecuted = pass;
    const candidate = await runPass(currentParams, pass);
    const size = candidate.bytes.byteLength;

    if (!smallestOverall || size < smallestOverall.bytes.byteLength) {
      smallestOverall = {
        bytes: candidate.bytes,
        params: currentParams,
        imagesRecompressed: candidate.imagesRecompressed,
      };
    }

    if (size <= safeTarget) {
      if (!bestUnderTarget || size > bestUnderTarget.bytes.byteLength) {
        bestUnderTarget = {
          bytes: candidate.bytes,
          params: currentParams,
          imagesRecompressed: candidate.imagesRecompressed,
        };
      }
      // Close enough to target with maximum quality
      if (size >= safeTarget * 0.85) {
        break;
      }
      low = currentParams.level;
    } else {
      high = currentParams.level;
    }

    if (pass === maxPasses || high - low < 0.04) {
      break;
    }

    const nextLevel = clamp((low + high) / 2, 0, 1);
    if (Math.abs(nextLevel - currentParams.level) < 0.03) {
      break;
    }
    currentParams = levelToParams(nextLevel);
  }

  const chosen = bestUnderTarget ?? smallestOverall;
  if (!chosen || chosen.bytes.byteLength >= originalBytes.byteLength) {
    return {
      bytes: originalBytes,
      originalSize: originalBytes.byteLength,
      compressedSize: originalBytes.byteLength,
      targetBytes: safeTarget,
      strategy,
      params: currentParams,
      imagesRecompressed: 0,
      passes: passesExecuted,
      hitTarget: originalBytes.byteLength <= safeTarget,
    };
  }

  return {
    bytes: chosen.bytes,
    originalSize: originalBytes.byteLength,
    compressedSize: chosen.bytes.byteLength,
    targetBytes: safeTarget,
    strategy,
    params: chosen.params,
    imagesRecompressed: chosen.imagesRecompressed,
    passes: passesExecuted,
    hitTarget: chosen.bytes.byteLength <= safeTarget,
  };
}

export function disposePdfAnalysis(analysis: PdfCompressionAnalysis | null): void {
  if (!analysis) return;
  for (const img of analysis.images) {
    img.decodedSource.dispose?.();
  }
  analysis.rasterPreviewSource?.dispose?.();
}
