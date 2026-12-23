import {
  PDFArray,
  PDFBool,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFString,
  concatTransformationMatrix,
  decodePDFRawStream,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
} from 'pdf-lib';
import { getPdfJs } from './pdfEngine';

export type CompressionStrategy = 'images' | 'rasterize';
export type ImageContentKind = 'lineArt' | 'grayscalePhoto' | 'photo';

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

export interface EncodedPdfImageResult {
  kind: 'jpeg' | 'flate-gray';
  bytes: Uint8Array;
  width: number;
  height: number;
  bitsPerComponent: 1 | 2 | 4 | 8;
  previewBlob?: Blob;
}

export interface PdfImageCodec {
  decodeJpeg(bytes: Uint8Array, width: number, height: number): Promise<DecodedImageHandle>;
  fromRgba(rgba: Uint8ClampedArray, width: number, height: number): Promise<DecodedImageHandle>;
  getRgba(
    handle: DecodedImageHandle,
    outWidth: number,
    outHeight: number,
  ): Promise<Uint8ClampedArray>;
  rgbaToPreviewBlob(rgba: Uint8ClampedArray, width: number, height: number): Promise<Blob>;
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
  filterType: 'dct' | 'flate' | 'raw' | 'other';
  components: 1 | 3 | 4;
  contentKind: ImageContentKind;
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
  optimizedBaseBytes: Uint8Array;
  optimizedBaseSize: number;
  structuralSavedBytes: number;
  pageCount: number;
  images: ExtractedPdfImage[];
  totalImageBytes: number;
  structuralBaseBytes: number;
  defaultStrategy: CompressionStrategy;
  rasterPageKind: ImageContentKind;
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
  codecKind: 'jpeg' | 'flate-gray';
  bitsPerComponent: 1 | 2 | 4 | 8;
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
const RASTER_BASE_SCALE = 2.0;
const MIN_IMAGE_DIM = 24;
const MIN_IMAGE_STREAM_BYTES = 1024;
const MIN_RESIZED_DIM = 96;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

let cachedFlateContext: PDFContext | null = null;

/**
 * Synchronously zlib/Flate-compresses raw bytes using pdf-lib's built-in stream compressor.
 */
export function deflateWithPdfLib(bytes: Uint8Array): Uint8Array {
  if (!cachedFlateContext) {
    cachedFlateContext = PDFContext.create();
  }
  const stream = cachedFlateContext.flateStream(bytes);
  return stream.getContents();
}

export function levelToParams(rawLevel: number): CompressionParams {
  const level = clamp(rawLevel, 0, 1);

  let jpegQuality: number;
  let imageScale: number;

  if (level >= 0.55) {
    const t = (level - 0.55) / 0.45;
    imageScale = 1.0;
    jpegQuality = lerp(0.62, 0.9, t);
  } else if (level >= 0.2) {
    const t = (level - 0.2) / 0.35;
    imageScale = lerp(0.58, 1.0, t);
    jpegQuality = lerp(0.38, 0.62, t);
  } else {
    const t = level / 0.2;
    imageScale = lerp(0.32, 0.58, t);
    jpegQuality = lerp(0.22, 0.38, t);
  }

  const rasterDpiScale = lerp(1.15, RASTER_BASE_SCALE, level);

  return {
    level: Number(level.toFixed(4)),
    jpegQuality: Number(clamp(jpegQuality, 0.2, 0.92).toFixed(3)),
    imageScale: Number(clamp(imageScale, 0.3, 1.0).toFixed(3)),
    rasterDpiScale: Number(clamp(rasterDpiScale, 1.0, 2.2).toFixed(3)),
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

/**
 * Classifies an image or rendered page as crisp B&W line art, grayscale photo, or color photo.
 */
export function classifyImageContent(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): ImageContentKind {
  const totalPixels = Math.max(0, Math.min(width * height, Math.floor(rgba.length / 4)));
  if (totalPixels === 0) return 'photo';

  const stride = Math.max(1, Math.floor(totalPixels / 12000));
  let sampled = 0;
  let grayCount = 0;
  let extremeCount = 0;
  let whiteCount = 0;

  for (let i = 0; i < totalPixels; i += stride) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC - minC <= 14) {
      grayCount += 1;
    }

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum >= 220 || lum <= 65) {
      extremeCount += 1;
    }
    if (lum >= 225) {
      whiteCount += 1;
    }
    sampled += 1;
  }

  if (sampled === 0) return 'photo';
  const grayRatio = grayCount / sampled;
  const extremeRatio = extremeCount / sampled;
  const whiteRatio = whiteCount / sampled;

  if (grayRatio >= 0.96) {
    if (extremeRatio >= 0.72 && whiteRatio >= 0.35) {
      return 'lineArt';
    }
    return 'grayscalePhoto';
  }
  return 'photo';
}

/**
 * Packs RGBA image data into byte-aligned MSB-first grayscale bits (1, 2, 4, or 8 bpc).
 */
export function packGrayscaleBits(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bpc: 1 | 2 | 4 | 8,
): Uint8Array {
  const rowBytes = Math.ceil((width * bpc) / 8);
  const out = new Uint8Array(height * rowBytes);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    const pxRow = y * width;

    for (let x = 0; x < width; x += 1) {
      const o = (pxRow + x) * 4;
      const r = rgba[o] ?? 255;
      const g = rgba[o + 1] ?? 255;
      const b = rgba[o + 2] ?? 255;
      let lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      if (lum >= 242) lum = 255;
      else if (lum <= 18) lum = 0;

      if (bpc === 8) {
        out[rowStart + x] = lum;
      } else if (bpc === 4) {
        const q = Math.min(15, Math.round((lum / 255) * 15));
        const byteIdx = rowStart + (x >> 1);
        out[byteIdx] |= (x & 1) === 0 ? q << 4 : q;
      } else if (bpc === 2) {
        const q = Math.min(3, Math.round((lum / 255) * 3));
        const byteIdx = rowStart + (x >> 2);
        const shift = (3 - (x & 3)) * 2;
        out[byteIdx] |= q << shift;
      } else {
        // 1-bit threshold 178 preserves thin schematic lines and crisp small typography
        if (lum >= 178) {
          const byteIdx = rowStart + (x >> 3);
          out[byteIdx] |= 1 << (7 - (x & 7));
        }
      }
    }
  }

  return out;
}

/**
 * Unpacks MSB-first byte-aligned grayscale bits (1, 2, 4, or 8 bpc) back into RGBA for exact live preview.
 */
export function unpackGrayscaleBitsToRgba(
  packed: Uint8Array,
  width: number,
  height: number,
  bpc: 1 | 2 | 4 | 8,
): Uint8ClampedArray {
  const rowBytes = Math.ceil((width * bpc) / 8);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const maxVal = (1 << bpc) - 1;
  const mask = maxVal;

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    const pxRow = y * width;

    for (let x = 0; x < width; x += 1) {
      let q = 0;
      if (bpc === 8) {
        q = packed[rowStart + x] ?? 255;
      } else {
        const bitPos = x * bpc;
        const byteIdx = rowStart + (bitPos >> 3);
        const shift = 8 - bpc - (bitPos & 7);
        q = ((packed[byteIdx] ?? 0) >> shift) & mask;
      }
      const lum = maxVal > 0 ? Math.round((q / maxVal) * 255) : 0;
      const o = (pxRow + x) * 4;
      rgba[o] = lum;
      rgba[o + 1] = lum;
      rgba[o + 2] = lum;
      rgba[o + 3] = 255;
    }
  }

  return rgba;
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
 * Decodes PDF Flate/LZW predictor-filtered bytes (TIFF Predictor 2 and PNG Predictors 10..15).
 * Correctly handles sub-byte bit depths (bpc = 1, 2, 4, 8).
 */
export function unfilterPredictor(
  data: Uint8Array,
  width: number,
  height: number,
  components: number,
  predictor: number,
  bitsPerComponent = 8,
  columnsOverride?: number,
): Uint8Array {
  if (predictor <= 1) {
    return data;
  }

  const cols = columnsOverride && columnsOverride > 0 ? columnsOverride : width;
  const rowBytes = Math.ceil((cols * bitsPerComponent * components) / 8);
  const bpp = Math.max(1, Math.ceil((bitsPerComponent * components) / 8));

  if (predictor === 2) {
    const out = new Uint8Array(height * rowBytes);
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * rowBytes;
      for (let x = 0; x < rowBytes; x += 1) {
        const srcIdx = rowOffset + x;
        const val = srcIdx < data.length ? data[srcIdx] : 0;
        const left = x >= bpp ? out[srcIdx - bpp] : 0;
        out[srcIdx] = (val + left) & 0xff;
      }
    }
    return out;
  }

  if (predictor >= 10 && predictor <= 15) {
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

function unpackRowSamples(
  data: Uint8Array,
  width: number,
  height: number,
  components: number,
  bpc: number,
): Uint8Array {
  const rowSamples = width * components;
  const rowBytes = Math.ceil((rowSamples * bpc) / 8);
  const out = new Uint8Array(height * rowSamples);
  const mask = (1 << bpc) - 1;

  for (let y = 0; y < height; y += 1) {
    const srcRow = y * rowBytes;
    const dstRow = y * rowSamples;
    if (bpc === 8) {
      for (let i = 0; i < rowSamples; i += 1) {
        out[dstRow + i] = data[srcRow + i] ?? 0;
      }
    } else {
      for (let i = 0; i < rowSamples; i += 1) {
        const bitPos = i * bpc;
        const byteIdx = srcRow + (bitPos >> 3);
        const shift = 8 - bpc - (bitPos & 7);
        out[dstRow + i] = ((data[byteIdx] ?? 0) >> shift) & mask;
      }
    }
  }
  return out;
}

function cmykToRgb(c: number, m: number, y: number, k: number): [number, number, number] {
  const cn = c / 255;
  const mn = m / 255;
  const yn = y / 255;
  const kn = k / 255;
  const r = Math.round(255 * (1 - cn) * (1 - kn));
  const g = Math.round(255 * (1 - mn) * (1 - kn));
  const b = Math.round(255 * (1 - yn) * (1 - kn));
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
}

function samplesToRgbaWithBpc(
  rawBytes: Uint8Array,
  width: number,
  height: number,
  components: 1 | 3 | 4,
  bpc: 1 | 2 | 4 | 8,
  invertSamples: boolean,
): Uint8ClampedArray | null {
  const pixelCount = width * height;
  const rowBytes = Math.ceil((width * components * bpc) / 8);
  if (rawBytes.length < height * rowBytes) {
    return null;
  }

  const samples = unpackRowSamples(rawBytes, width, height, components, bpc);
  const maxVal = (1 << bpc) - 1;
  const scaleTo255 = (v: number) => {
    const norm = maxVal > 0 ? v / maxVal : 0;
    const adj = invertSamples ? 1 - norm : norm;
    return clamp(Math.round(adj * 255), 0, 255);
  };

  const rgba = new Uint8ClampedArray(pixelCount * 4);
  if (components === 3) {
    for (let i = 0; i < pixelCount; i += 1) {
      const si = i * 3;
      const di = i * 4;
      rgba[di] = scaleTo255(samples[si]);
      rgba[di + 1] = scaleTo255(samples[si + 1]);
      rgba[di + 2] = scaleTo255(samples[si + 2]);
      rgba[di + 3] = 255;
    }
  } else if (components === 1) {
    for (let i = 0; i < pixelCount; i += 1) {
      const g = scaleTo255(samples[i]);
      const di = i * 4;
      rgba[di] = g;
      rgba[di + 1] = g;
      rgba[di + 2] = g;
      rgba[di + 3] = 255;
    }
  } else {
    for (let i = 0; i < pixelCount; i += 1) {
      const si = i * 4;
      const [r, g, b] = cmykToRgb(
        scaleTo255(samples[si]),
        scaleTo255(samples[si + 1]),
        scaleTo255(samples[si + 2]),
        scaleTo255(samples[si + 3]),
      );
      const di = i * 4;
      rgba[di] = r;
      rgba[di + 1] = g;
      rgba[di + 2] = b;
      rgba[di + 3] = 255;
    }
  }
  return rgba;
}

function indexedSamplesToRgba(
  rawBytes: Uint8Array,
  width: number,
  height: number,
  bpc: 1 | 2 | 4 | 8,
  palette: Uint8Array,
  baseComponents: 1 | 3 | 4,
  hival: number,
): Uint8ClampedArray | null {
  const pixelCount = width * height;
  const rowBytes = Math.ceil((width * bpc) / 8);
  if (rawBytes.length < height * rowBytes) {
    return null;
  }

  const indices = unpackRowSamples(rawBytes, width, height, 1, bpc);
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const maxIdx = Math.min(hival, Math.floor(palette.length / baseComponents) - 1);
  if (maxIdx < 0) return null;

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = Math.min(maxIdx, indices[i]);
    const pOff = idx * baseComponents;
    const di = i * 4;
    if (baseComponents === 3) {
      rgba[di] = palette[pOff];
      rgba[di + 1] = palette[pOff + 1];
      rgba[di + 2] = palette[pOff + 2];
      rgba[di + 3] = 255;
    } else if (baseComponents === 1) {
      const g = palette[pOff];
      rgba[di] = g;
      rgba[di + 1] = g;
      rgba[di + 2] = g;
      rgba[di + 3] = 255;
    } else {
      const [r, g, b] = cmykToRgb(
        palette[pOff],
        palette[pOff + 1],
        palette[pOff + 2],
        palette[pOff + 3],
      );
      rgba[di] = r;
      rgba[di + 1] = g;
      rgba[di + 2] = b;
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

  // Multi-step halving avoids aliasing when aggressively downscaling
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

    async getRgba(handle, outWidth, outHeight) {
      const src = handle.data as HTMLCanvasElement;
      const target = drawResizedCanvas(src, outWidth, outHeight);
      const ctx = target.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D is unavailable');
      return new Uint8ClampedArray(ctx.getImageData(0, 0, target.width, target.height).data);
    },

    async rgbaToPreviewBlob(rgba, width, height) {
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D is unavailable');
      const clamped = new Uint8ClampedArray(rgba.byteLength);
      clamped.set(rgba);
      ctx.putImageData(new ImageData(clamped, width, height), 0, 0);
      return canvasToBlob(canvas, 'image/png');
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

function fnv1a64Hex(bytes: Uint8Array): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= BigInt(bytes[i]);
    h = BigInt.asUintN(64, h * prime);
  }
  return h.toString(16);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function buildDictSignature(dict: PDFDict): string {
  const parts: string[] = [];
  for (const [key, val] of dict.entries()) {
    if (key === PDFName.of('Length')) continue;
    parts.push(`${key.asString()}:${val.toString()}`);
  }
  parts.sort();
  return parts.join('|');
}

function resolveIccComponents(pdfDoc: PDFDocument, profileObj: PDFObject | undefined): 1 | 3 | 4 | null {
  let stream: PDFRawStream | null = null;
  if (profileObj instanceof PDFRawStream) {
    stream = profileObj;
  } else if (profileObj instanceof PDFRef) {
    const looked = pdfDoc.context.lookup(profileObj);
    if (looked instanceof PDFRawStream) stream = looked;
  }
  if (!stream) return null;
  const nObj = stream.dict.lookup(PDFName.of('N'));
  if (!(nObj instanceof PDFNumber)) return null;
  const n = nObj.asNumber();
  if (n === 1 || n === 3 || n === 4) return n;
  return null;
}

function simplifyIccBasedColorSpaceObj(
  pdfDoc: PDFDocument,
  csObj: PDFObject | undefined,
): { replacement: PDFName; freedRef: PDFRef | null } | null {
  if (!csObj) return null;
  let arr: PDFArray | null = null;
  if (csObj instanceof PDFArray) {
    arr = csObj;
  } else if (csObj instanceof PDFRef) {
    const resolved = pdfDoc.context.lookup(csObj);
    if (resolved instanceof PDFArray) arr = resolved;
  }
  if (!arr || arr.size() < 2) return null;
  if (arr.lookup(0) !== PDFName.of('ICCBased')) return null;

  const rawProfile = arr.get(1);
  const n = resolveIccComponents(pdfDoc, rawProfile);
  if (n === 3) {
    return {
      replacement: PDFName.of('DeviceRGB'),
      freedRef: rawProfile instanceof PDFRef ? rawProfile : null,
    };
  }
  if (n === 1) {
    return {
      replacement: PDFName.of('DeviceGray'),
      freedRef: rawProfile instanceof PDFRef ? rawProfile : null,
    };
  }
  return null;
}

function countRefUsages(doc: PDFDocument): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (ref: PDFRef) => {
    const k = refKey(ref);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const visit = (val: PDFObject) => {
      if (val instanceof PDFRef) {
        bump(val);
      } else if (val instanceof PDFDict) {
        for (const [, v] of val.entries()) visit(v);
      } else if (val instanceof PDFArray) {
        for (let i = 0; i < val.size(); i += 1) {
          const item = val.get(i);
          if (item) visit(item);
        }
      }
    };
    if (obj instanceof PDFRawStream) {
      visit(obj.dict);
    } else {
      visit(obj);
    }
  }
  return counts;
}

function replaceRefsInDoc(doc: PDFDocument, remap: Map<string, PDFRef>): void {
  if (remap.size === 0) return;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    const rewriteDict = (dict: PDFDict) => {
      for (const [key, val] of dict.entries()) {
        if (val instanceof PDFRef) {
          const target = remap.get(refKey(val));
          if (target) dict.set(key, target);
        } else if (val instanceof PDFDict) {
          rewriteDict(val);
        } else if (val instanceof PDFArray) {
          rewriteArray(val);
        }
      }
    };
    const rewriteArray = (arr: PDFArray) => {
      for (let i = 0; i < arr.size(); i += 1) {
        const item = arr.get(i);
        if (item instanceof PDFRef) {
          const target = remap.get(refKey(item));
          if (target) arr.set(i, target);
        } else if (item instanceof PDFDict) {
          rewriteDict(item);
        } else if (item instanceof PDFArray) {
          rewriteArray(item);
        }
      }
    };
    if (obj instanceof PDFRawStream) {
      rewriteDict(obj.dict);
    } else if (obj instanceof PDFDict) {
      rewriteDict(obj);
    } else if (obj instanceof PDFArray) {
      rewriteArray(obj);
    }
  }
}

function safeDecodeRawStream(stream: PDFRawStream): Uint8Array | null {
  try {
    const filter = stream.dict.lookup(PDFName.of('Filter'));
    if (!filter) return stream.contents;
    return decodePDFRawStream(stream).decode();
  } catch {
    return null;
  }
}

/**
 * Lossless structural PDF optimizer:
 * - Rebuilds via copyPages to drop StructTreeRoot, Metadata, PieceInfo, OutputIntents, dead revisions, and orphans
 * - Strips page Thumb/PieceInfo/Metadata/StructParents bloat
 * - Simplifies standard ICCBased ColorSpaces to DeviceRGB/DeviceGray
 * - Removes 100%-opaque /SMask alpha streams
 * - Compresses uncompressed non-image streams & re-deflates Flate streams when smaller
 * - Deduplicates identical indirect streams (>= 512 bytes)
 */
export async function optimizePdfStructure(
  originalBytes: Uint8Array,
): Promise<{ bytes: Uint8Array; savedBytes: number }> {
  const originalSize = originalBytes.byteLength;
  try {
    const srcDoc = await PDFDocument.load(originalBytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });

    let workDoc: PDFDocument;
    try {
      const cleanDoc = await PDFDocument.create();
      const copiedPages = await cleanDoc.copyPages(srcDoc, srcDoc.getPageIndices());
      for (const page of copiedPages) {
        cleanDoc.addPage(page);
      }
      workDoc = cleanDoc;
    } catch {
      // Fallback: strip top-level bloat keys in-place on malformed PDFs where copyPages fails
      const catalog = srcDoc.catalog;
      for (const k of ['Metadata', 'StructTreeRoot', 'PieceInfo', 'MarkInfo', 'OutputIntents', 'AF', 'SpiderInfo']) {
        catalog.delete(PDFName.of(k));
      }
      workDoc = srcDoc;
    }

    // 1. Strip per-page optional bloat keys
    for (const page of workDoc.getPages()) {
      for (const k of ['Thumb', 'PieceInfo', 'Metadata', 'StructParents']) {
        page.node.delete(PDFName.of(k));
      }
    }

    // 2. Simplify standard ICCBased ColorSpaces -> DeviceRGB / DeviceGray
    const candidateFreeRefs = new Set<string>();
    for (const [, obj] of workDoc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      const csVal = obj.dict.get(PDFName.of('ColorSpace'));
      const simplified = simplifyIccBasedColorSpaceObj(workDoc, csVal);
      if (simplified) {
        obj.dict.set(PDFName.of('ColorSpace'), simplified.replacement);
        if (simplified.freedRef) candidateFreeRefs.add(refKey(simplified.freedRef));
      }
    }

    // 3. Strip 100%-opaque /SMask streams
    for (const [, obj] of workDoc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      if (obj.dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
      const smaskRef = obj.dict.get(PDFName.of('SMask'));
      if (!(smaskRef instanceof PDFRef)) continue;
      const smaskObj = workDoc.context.lookup(smaskRef);
      if (!(smaskObj instanceof PDFRawStream)) continue;
      const bpcObj = smaskObj.dict.lookup(PDFName.of('BitsPerComponent'));
      const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
      if (bpc !== 8) continue;
      const decoded = safeDecodeRawStream(smaskObj);
      if (!decoded || decoded.length === 0) continue;

      let allOpaque = true;
      for (let i = 0; i < decoded.length; i += 1) {
        if (decoded[i] < 254) {
          allOpaque = false;
          break;
        }
      }
      if (allOpaque) {
        obj.dict.delete(PDFName.of('SMask'));
        candidateFreeRefs.add(refKey(smaskRef));
      }
    }

    // Remove newly unreferenced ICC profile / opaque SMask streams
    if (candidateFreeRefs.size > 0) {
      const usageCounts = countRefUsages(workDoc);
      for (const key of candidateFreeRefs) {
        if ((usageCounts.get(key) ?? 0) === 0) {
          const [objNumStr, genStr] = key.split('_');
          workDoc.context.delete(PDFRef.of(Number(objNumStr), Number(genStr)));
        }
      }
    }

    // 4. Compress uncompressed non-image streams & re-deflate Flate streams without DecodeParms
    for (const [ref, obj] of workDoc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      if (obj.dict.lookup(PDFName.of('Subtype')) === PDFName.of('Image')) continue;
      const streamType = obj.dict.lookup(PDFName.of('Type'));
      if (streamType === PDFName.of('ObjStm') || streamType === PDFName.of('XRef')) continue;

      const filter = obj.dict.lookup(PDFName.of('Filter'));
      const decodeParms = obj.dict.lookup(PDFName.of('DecodeParms'));

      if (!filter && obj.contents.byteLength >= 128) {
        const compressed = deflateWithPdfLib(obj.contents);
        if (compressed.byteLength < obj.contents.byteLength) {
          obj.dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
          obj.dict.set(PDFName.of('Length'), PDFNumber.of(compressed.byteLength));
          obj.dict.delete(PDFName.of('DecodeParms'));
          workDoc.context.assign(ref, PDFRawStream.of(obj.dict, compressed));
        }
      } else if (
        filter === PDFName.of('FlateDecode') &&
        !decodeParms &&
        obj.contents.byteLength >= 256
      ) {
        const decoded = safeDecodeRawStream(obj);
        if (decoded && decoded.byteLength > 0) {
          const recompressed = deflateWithPdfLib(decoded);
          if (recompressed.byteLength < obj.contents.byteLength) {
            obj.dict.set(PDFName.of('Length'), PDFNumber.of(recompressed.byteLength));
            workDoc.context.assign(ref, PDFRawStream.of(obj.dict, recompressed));
          }
        }
      }
    }

    // 5. Deduplicate identical indirect streams (>= 512 bytes)
    const buckets = new Map<string, Array<{ ref: PDFRef; contents: Uint8Array }>>();
    const remap = new Map<string, PDFRef>();
    for (const [ref, obj] of workDoc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFRawStream)) continue;
      if (obj.contents.byteLength < 512) continue;
      const t = obj.dict.lookup(PDFName.of('Type'));
      if (
        t === PDFName.of('Page') ||
        t === PDFName.of('ObjStm') ||
        t === PDFName.of('XRef') ||
        t === PDFName.of('Sig')
      ) {
        continue;
      }

      const key = `${obj.contents.byteLength}:${fnv1a64Hex(obj.contents)}:${buildDictSignature(obj.dict)}`;
      const bucket = buckets.get(key);
      if (!bucket) {
        buckets.set(key, [{ ref, contents: obj.contents }]);
      } else {
        const match = bucket.find((entry) => bytesEqual(entry.contents, obj.contents));
        if (match) {
          remap.set(refKey(ref), match.ref);
        } else {
          bucket.push({ ref, contents: obj.contents });
        }
      }
    }

    if (remap.size > 0) {
      replaceRefsInDoc(workDoc, remap);
      for (const dupKey of remap.keys()) {
        const [objNumStr, genStr] = dupKey.split('_');
        workDoc.context.delete(PDFRef.of(Number(objNumStr), Number(genStr)));
      }
    }

    const saved = new Uint8Array(
      await workDoc.save({
        useObjectStreams: true,
        addDefaultPage: false,
        updateFieldAppearances: false,
      }),
    );

    if (saved.byteLength < originalSize) {
      return {
        bytes: saved,
        savedBytes: originalSize - saved.byteLength,
      };
    }
    return { bytes: originalBytes, savedBytes: 0 };
  } catch {
    return { bytes: originalBytes, savedBytes: 0 };
  }
}

function isInvertedDecodeArray(decodeObj: PDFObject | undefined, components: number): boolean {
  if (!(decodeObj instanceof PDFArray)) return false;
  if (decodeObj.size() !== components * 2) return false;
  for (let i = 0; i < components; i += 1) {
    const a = decodeObj.lookup(i * 2);
    const b = decodeObj.lookup(i * 2 + 1);
    const av = a instanceof PDFNumber ? a.asNumber() : NaN;
    const bv = b instanceof PDFNumber ? b.asNumber() : NaN;
    if (av !== 1 || bv !== 0) return false;
  }
  return true;
}

function isSupportedDecodeArray(decodeObj: PDFObject | undefined, components: number): {
  supported: boolean;
  inverted: boolean;
} {
  if (!decodeObj) return { supported: true, inverted: false };
  if (!(decodeObj instanceof PDFArray)) return { supported: false, inverted: false };
  if (decodeObj.size() === 0 || decodeObj.size() % 2 !== 0) {
    return { supported: false, inverted: false };
  }

  let isDefault = true;
  for (let i = 0; i < decodeObj.size(); i += 2) {
    const a = decodeObj.lookup(i);
    const b = decodeObj.lookup(i + 1);
    const av = a instanceof PDFNumber ? a.asNumber() : NaN;
    const bv = b instanceof PDFNumber ? b.asNumber() : NaN;
    if (av !== 0 || bv !== 1) {
      isDefault = false;
      break;
    }
  }
  if (isDefault) return { supported: true, inverted: false };
  if (isInvertedDecodeArray(decodeObj, components)) {
    return { supported: true, inverted: true };
  }
  return { supported: false, inverted: false };
}

interface ResolvedColorSpace {
  kind: 'direct' | 'indexed';
  components: 1 | 3 | 4;
  palette?: Uint8Array;
  hival?: number;
}

function extractPaletteBytes(pdfDoc: PDFDocument, lookupObj: PDFObject | undefined): Uint8Array | null {
  if (!lookupObj) return null;
  let resolved: PDFObject | undefined = lookupObj;
  if (lookupObj instanceof PDFRef) {
    resolved = pdfDoc.context.lookup(lookupObj);
  }
  if (resolved instanceof PDFHexString || resolved instanceof PDFString) {
    return resolved.asBytes();
  }
  if (resolved instanceof PDFRawStream) {
    return safeDecodeRawStream(resolved);
  }
  return null;
}

function resolveColorSpaceInfo(pdfDoc: PDFDocument, csObj: PDFObject | undefined): ResolvedColorSpace | null {
  if (!csObj) return null;
  let resolved: PDFObject | undefined = csObj;
  if (csObj instanceof PDFRef) {
    resolved = pdfDoc.context.lookup(csObj);
  }
  if (resolved instanceof PDFName) {
    if (resolved === PDFName.of('DeviceRGB')) return { kind: 'direct', components: 3 };
    if (resolved === PDFName.of('DeviceGray')) return { kind: 'direct', components: 1 };
    if (resolved === PDFName.of('DeviceCMYK')) return { kind: 'direct', components: 4 };
    return null;
  }
  if (resolved instanceof PDFArray && resolved.size() >= 2) {
    const csKind = resolved.lookup(0);
    if (csKind === PDFName.of('ICCBased')) {
      const n = resolveIccComponents(pdfDoc, resolved.get(1));
      if (!n) return null;
      return { kind: 'direct', components: n };
    }
    if (csKind === PDFName.of('Indexed') && resolved.size() >= 4) {
      const baseCs = resolveColorSpaceInfo(pdfDoc, resolved.get(1));
      if (!baseCs || baseCs.kind !== 'direct') return null;
      const hivalObj = resolved.lookup(2);
      if (!(hivalObj instanceof PDFNumber)) return null;
      const hival = clamp(Math.round(hivalObj.asNumber()), 0, 255);
      const palette = extractPaletteBytes(pdfDoc, resolved.get(3));
      if (!palette) return null;
      return {
        kind: 'indexed',
        components: baseCs.components,
        palette,
        hival,
      };
    }
  }
  return null;
}

function getDecodeParmsDict(dict: PDFDict): PDFDict | null {
  const parms = dict.lookup(PDFName.of('DecodeParms'));
  if (!parms) return null;
  if (parms instanceof PDFDict) return parms;
  if (parms instanceof PDFArray && parms.size() >= 1) {
    const last = parms.lookup(parms.size() - 1);
    if (last instanceof PDFDict) return last;
    const first = parms.lookup(0);
    if (first instanceof PDFDict) return first;
  }
  return null;
}

function getPredictorInfo(dict: PDFDict): { predictor: number; columns?: number } {
  const parmsDict = getDecodeParmsDict(dict);
  if (!parmsDict) return { predictor: 1 };
  const predObj = parmsDict.lookup(PDFName.of('Predictor'));
  const colObj = parmsDict.lookup(PDFName.of('Columns'));
  return {
    predictor: predObj instanceof PDFNumber ? predObj.asNumber() : 1,
    columns: colObj instanceof PDFNumber ? colObj.asNumber() : undefined,
  };
}

function extractFilterList(dict: PDFDict): PDFName[] | null {
  const filterObj = dict.lookup(PDFName.of('Filter'));
  if (!filterObj) return [];
  if (filterObj instanceof PDFName) return [filterObj];
  if (filterObj instanceof PDFArray) {
    const list: PDFName[] = [];
    for (let i = 0; i < filterObj.size(); i += 1) {
      const f = filterObj.lookup(i);
      if (!(f instanceof PDFName)) return null;
      list.push(f);
    }
    return list;
  }
  return null;
}

function decodeLeadingFiltersForDct(
  pdfDoc: PDFDocument,
  stream: PDFRawStream,
  leadingFilters: PDFName[],
): Uint8Array | null {
  if (leadingFilters.length === 0) return stream.contents;
  const tempDict = stream.dict.clone(pdfDoc.context);
  if (leadingFilters.length === 1) {
    tempDict.set(PDFName.of('Filter'), leadingFilters[0]);
  } else {
    tempDict.set(PDFName.of('Filter'), pdfDoc.context.obj(leadingFilters));
  }
  tempDict.delete(PDFName.of('DecodeParms'));
  try {
    return decodePDFRawStream(PDFRawStream.of(tempDict, stream.contents)).decode();
  } catch {
    return null;
  }
}

async function extractRecompressibleImages(
  pdfDoc: PDFDocument,
  codec: PdfImageCodec,
): Promise<ExtractedPdfImage[]> {
  const indirectObjects = pdfDoc.context.enumerateIndirectObjects();
  const maskedRefs = new Set<string>();

  // Pass 1: collect indirect refs referenced as /SMask or /Mask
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
    const rawBpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
    if (rawBpc !== 1 && rawBpc !== 2 && rawBpc !== 4 && rawBpc !== 8) continue;
    const bpc = rawBpc as 1 | 2 | 4 | 8;

    const csInfo = resolveColorSpaceInfo(pdfDoc, dict.get(PDFName.of('ColorSpace')));
    if (!csInfo) continue;

    const decodeCheck = isSupportedDecodeArray(
      dict.lookup(PDFName.of('Decode')),
      csInfo.kind === 'indexed' ? 1 : csInfo.components,
    );
    if (!decodeCheck.supported && csInfo.kind === 'direct') continue;

    const filters = extractFilterList(dict);
    if (!filters) continue;

    try {
      let decodedSource: DecodedImageHandle;
      let filterType: ExtractedPdfImage['filterType'] = 'raw';

      const lastFilter = filters.length > 0 ? filters[filters.length - 1] : null;
      if (lastFilter === PDFName.of('DCTDecode')) {
        const jpegBytes = decodeLeadingFiltersForDct(pdfDoc, obj, filters.slice(0, -1));
        if (!jpegBytes) continue;
        decodedSource = await codec.decodeJpeg(jpegBytes, width, height);
        filterType = 'dct';
      } else {
        const rawDecoded =
          filters.length === 0 ? obj.contents : safeDecodeRawStream(obj);
        if (!rawDecoded) continue;

        filterType =
          filters.length === 0
            ? 'raw'
            : filters.length === 1 && filters[0] === PDFName.of('FlateDecode')
              ? 'flate'
              : 'other';

        const { predictor, columns } =
          filters.length > 0 ? getPredictorInfo(dict) : { predictor: 1, columns: undefined };
        const effectiveComponents = csInfo.kind === 'indexed' ? 1 : csInfo.components;
        const unfiltered = unfilterPredictor(
          rawDecoded,
          width,
          height,
          effectiveComponents,
          predictor,
          bpc,
          columns,
        );

        let rgba: Uint8ClampedArray | null;
        if (csInfo.kind === 'indexed' && csInfo.palette && csInfo.hival !== undefined) {
          rgba = indexedSamplesToRgba(
            unfiltered,
            width,
            height,
            bpc,
            csInfo.palette,
            csInfo.components,
            csInfo.hival,
          );
        } else {
          rgba = samplesToRgbaWithBpc(
            unfiltered,
            width,
            height,
            csInfo.components,
            bpc,
            decodeCheck.inverted,
          );
        }
        if (!rgba) continue;
        decodedSource = await codec.fromRgba(rgba, width, height);
      }

      const sampleW = Math.min(decodedSource.width || width, 256);
      const sampleH = Math.min(decodedSource.height || height, 256);
      const sampleRgba = await codec.getRgba(decodedSource, sampleW, sampleH);
      const contentKind = classifyImageContent(sampleRgba, sampleW, sampleH);

      images.push({
        id: refKey(ref),
        objectNumber: ref.objectNumber,
        generationNumber: ref.generationNumber,
        width: decodedSource.width || width,
        height: decodedSource.height || height,
        originalStreamBytes,
        filterType,
        components: csInfo.components,
        contentKind,
        hasSMask: Boolean(dict.get(PDFName.of('SMask'))),
        decodedSource,
      });
    } catch {
      // Skip exotic or corrupted individual image streams safely
    }
  }

  images.sort((a, b) => {
    const aLarge = a.width >= 64 && a.height >= 64 ? 1 : 0;
    const bLarge = b.width >= 64 && b.height >= 64 ? 1 : 0;
    if (aLarge !== bLarge) return bLarge - aLarge;
    return b.originalStreamBytes - a.originalStreamBytes;
  });

  return images;
}

/**
 * Smart hybrid image encoder:
 * - B&W line art (diagrams, schematics, text pages) -> crisp 1/2/4-bit DeviceGray FlateDecode
 * - Grayscale / color photos -> sharp JPEG
 */
async function encodeImageSmart(
  handle: DecodedImageHandle,
  contentKind: ImageContentKind,
  params: CompressionParams,
  strategy: CompressionStrategy,
  codec: PdfImageCodec,
  includePreviewBlob: boolean,
  alreadyScaled = false,
): Promise<EncodedPdfImageResult> {
  const level = clamp(params.level, 0, 1);

  if (contentKind === 'lineArt') {
    let bpc: 1 | 2 | 4;
    let targetScale: number;

    if (level >= 0.55) {
      bpc = 4;
      targetScale = alreadyScaled
        ? 1.0
        : strategy === 'rasterize'
          ? clamp(params.rasterDpiScale / RASTER_BASE_SCALE, 0.78, 1.0)
          : lerp(0.88, 1.0, (level - 0.55) / 0.45);
    } else if (level >= 0.25) {
      bpc = 2;
      targetScale = alreadyScaled
        ? 1.0
        : strategy === 'rasterize'
          ? clamp(lerp(0.75, 0.92, (level - 0.25) / 0.3), 0.72, 0.95)
          : lerp(0.75, 0.9, (level - 0.25) / 0.3);
    } else {
      bpc = 1;
      targetScale = alreadyScaled
        ? 1.0
        : strategy === 'rasterize'
          ? clamp(lerp(0.68, 0.85, level / 0.25), 0.68, 0.9)
          : lerp(0.68, 0.85, level / 0.25);
    }

    const target = computeScaledDimensions(handle.width, handle.height, targetScale);
    const rgba = await codec.getRgba(handle, target.width, target.height);
    const packed = packGrayscaleBits(rgba, target.width, target.height, bpc);
    const flateBytes = deflateWithPdfLib(packed);

    let useJpegFallback = false;
    let jpegFallback: EncodedJpegResult | null = null;
    if (bpc >= 4 && target.width * target.height > 120_000) {
      jpegFallback = await codec.encodeJpeg(
        handle,
        target.width,
        target.height,
        params.jpegQuality,
      );
      if (flateBytes.byteLength > jpegFallback.bytes.byteLength * 1.15) {
        useJpegFallback = true;
      }
    }

    if (useJpegFallback && jpegFallback) {
      return {
        kind: 'jpeg',
        bytes: jpegFallback.bytes,
        width: jpegFallback.width,
        height: jpegFallback.height,
        bitsPerComponent: 8,
        previewBlob: includePreviewBlob ? jpegFallback.blob : undefined,
      };
    }

    let previewBlob: Blob | undefined;
    if (includePreviewBlob) {
      const unpacked = unpackGrayscaleBitsToRgba(packed, target.width, target.height, bpc);
      previewBlob = await codec.rgbaToPreviewBlob(unpacked, target.width, target.height);
    }

    return {
      kind: 'flate-gray',
      bytes: flateBytes,
      width: target.width,
      height: target.height,
      bitsPerComponent: bpc,
      previewBlob,
    };
  }

  // Grayscale photos and full-color photos use JPEG encoding
  const effectiveScale = alreadyScaled
    ? 1.0
    : strategy === 'rasterize'
      ? clamp(params.rasterDpiScale / RASTER_BASE_SCALE, 0.55, 1.0)
      : params.imageScale;

  const target = computeScaledDimensions(handle.width, handle.height, effectiveScale);
  const encoded = await codec.encodeJpeg(handle, target.width, target.height, params.jpegQuality);

  return {
    kind: 'jpeg',
    bytes: encoded.bytes,
    width: encoded.width,
    height: encoded.height,
    bitsPerComponent: 8,
    previewBlob: includePreviewBlob ? encoded.blob : undefined,
  };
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
  upperCapBytes: number,
  originalSize: number,
): StrategyBounds {
  if (curve.length === 0) {
    return {
      minBytes: upperCapBytes,
      maxBytes: upperCapBytes,
      canCompress: false,
    };
  }
  const minBytes = Math.max(4096, Math.min(curve[0].estimatedBytes, upperCapBytes));
  const maxBytes = Math.max(
    minBytes,
    Math.min(curve[curve.length - 1].estimatedBytes, upperCapBytes),
  );
  const canCompress = minBytes < originalSize * 0.96 && maxBytes > minBytes;
  return {
    minBytes: Math.round(minBytes),
    maxBytes: Math.round(maxBytes),
    canCompress,
  };
}

async function calibrateImagesCurve(
  optimizedBaseSize: number,
  images: ExtractedPdfImage[],
  totalImageBytes: number,
  structuralBaseBytes: number,
  codec: PdfImageCodec,
): Promise<CalibrationPoint[]> {
  if (images.length === 0 || totalImageBytes <= 0) {
    return ANCHOR_LEVELS.map((level) => ({
      level,
      estimatedBytes: optimizedBaseSize,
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
      const encoded = await encodeImageSmart(
        img.decodedSource,
        img.contentKind,
        params,
        'images',
        codec,
        false,
      );
      sampleCompressedTotal += Math.min(encoded.bytes.byteLength, img.originalStreamBytes);
    }
    const ratio = sampleOrigTotal > 0 ? clamp(sampleCompressedTotal / sampleOrigTotal, 0, 1) : 1;
    const rawEstimate = Math.round(structuralBaseBytes + totalImageBytes * ratio);
    const estimatedBytes = clamp(rawEstimate, 4096, optimizedBaseSize);
    points.push({ level, estimatedBytes, params });
  }

  return enforceMonotonicCurve(points);
}

async function calibrateRasterizeCurve(
  originalSize: number,
  pageCount: number,
  rasterPreviewSource: DecodedImageHandle,
  rasterPageKind: ImageContentKind,
  codec: PdfImageCodec,
): Promise<CalibrationPoint[]> {
  const points: CalibrationPoint[] = [];

  for (const level of ANCHOR_LEVELS) {
    const params = levelToParams(level);
    const encoded = await encodeImageSmart(
      rasterPreviewSource,
      rasterPageKind,
      params,
      'rasterize',
      codec,
      false,
    );
    const rawEstimate = Math.round(encoded.bytes.byteLength * Math.max(1, pageCount) * 1.04 + 4096);
    const estimatedBytes = clamp(rawEstimate, 4096, originalSize);
    points.push({ level, estimatedBytes, params });
  }

  return enforceMonotonicCurve(points);
}

/**
 * Pure inverse solver mapping a desired target file size back to optimal compression parameters.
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
  const sampleW = Math.min(rendered.handle.width, 320);
  const sampleH = Math.min(rendered.handle.height, 320);
  const sampleRgba = await codec.getRgba(rendered.handle, sampleW, sampleH);
  const rasterPageKind = classifyImageContent(sampleRgba, sampleW, sampleH);

  const curve = await calibrateRasterizeCurve(
    analysis.originalSize,
    analysis.pageCount,
    rendered.handle,
    rasterPageKind,
    codec,
  );
  const bounds = buildBoundsFromCurve(curve, analysis.originalSize, analysis.originalSize);

  return {
    ...analysis,
    rasterPageKind,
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
  const opt = await optimizePdfStructure(pdfBytes);
  const optimizedBaseBytes = opt.bytes;
  const optimizedBaseSize = optimizedBaseBytes.byteLength;
  const structuralSavedBytes = opt.savedBytes;

  const pdfDoc = await PDFDocument.load(optimizedBaseBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });
  const pageCount = Math.max(1, pdfDoc.getPageCount());
  const images = await extractRecompressibleImages(pdfDoc, codec);
  const totalImageBytes = images.reduce((sum, img) => sum + img.originalStreamBytes, 0);
  const structuralBaseBytes = Math.max(1024, optimizedBaseSize - totalImageBytes);

  const imagesCurve = await calibrateImagesCurve(
    optimizedBaseSize,
    images,
    totalImageBytes,
    structuralBaseBytes,
    codec,
  );
  const imagesBounds = buildBoundsFromCurve(imagesCurve, optimizedBaseSize, originalSize);

  const preferImages =
    images.length > 0 &&
    (imagesBounds.canCompress || structuralSavedBytes > originalSize * 0.05);

  let rasterPreviewSource: DecodedImageHandle | null = null;
  let rasterPageKind: ImageContentKind = 'photo';
  let rasterizeCurve: CalibrationPoint[] = [];
  let rasterizeBounds: StrategyBounds = {
    minBytes: optimizedBaseSize,
    maxBytes: optimizedBaseSize,
    canCompress: false,
  };

  if (!preferImages) {
    try {
      const rendered = await codec.renderPdfPage(optimizedBaseBytes, 1, RASTER_BASE_SCALE);
      rasterPreviewSource = rendered.handle;
      const sampleW = Math.min(rendered.handle.width, 320);
      const sampleH = Math.min(rendered.handle.height, 320);
      const sampleRgba = await codec.getRgba(rendered.handle, sampleW, sampleH);
      rasterPageKind = classifyImageContent(sampleRgba, sampleW, sampleH);

      rasterizeCurve = await calibrateRasterizeCurve(
        originalSize,
        pageCount,
        rasterPreviewSource,
        rasterPageKind,
        codec,
      );
      rasterizeBounds = buildBoundsFromCurve(rasterizeCurve, originalSize, originalSize);
    } catch {
      // Leave rasterize unavailable if page rendering fails in non-browser runtimes
    }
  }

  return {
    originalSize,
    optimizedBaseBytes,
    optimizedBaseSize,
    structuralSavedBytes,
    pageCount,
    images,
    totalImageBytes,
    structuralBaseBytes,
    defaultStrategy: preferImages ? 'images' : rasterizeBounds.canCompress ? 'rasterize' : 'images',
    rasterPageKind,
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
  contentKind: ImageContentKind = 'photo',
): Promise<PreviewRenderResult> {
  const encoded = await encodeImageSmart(source, contentKind, params, strategy, codec, true);
  const blob =
    encoded.previewBlob ??
    new Blob([new Uint8Array(encoded.bytes)], {
      type: encoded.kind === 'jpeg' ? 'image/jpeg' : 'application/octet-stream',
    });

  return {
    compressedBlob: blob,
    originalWidth: source.width,
    originalHeight: source.height,
    outputWidth: encoded.width,
    outputHeight: encoded.height,
    originalBytes,
    compressedBytes: encoded.bytes.byteLength,
    jpegQuality: params.jpegQuality,
    imageScale: Number((encoded.width / Math.max(1, source.width)).toFixed(3)),
    codecKind: encoded.kind,
    bitsPerComponent: encoded.bitsPerComponent,
  };
}

async function buildCompressedPdfWithImages(
  baseBytes: Uint8Array,
  images: ExtractedPdfImage[],
  params: CompressionParams,
  codec: PdfImageCodec,
  pass: number,
  onProgress?: (progress: PdfCompressProgress) => void,
): Promise<{ bytes: Uint8Array; imagesRecompressed: number }> {
  const pdfDoc = await PDFDocument.load(baseBytes, {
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

    const encoded = await encodeImageSmart(
      img.decodedSource,
      img.contentKind,
      params,
      'images',
      codec,
      false,
    );

    if (encoded.bytes.byteLength >= img.originalStreamBytes) {
      continue;
    }

    const ref = PDFRef.of(img.objectNumber, img.generationNumber);
    const existingObj = pdfDoc.context.lookup(ref);
    const existingDict = existingObj instanceof PDFRawStream ? existingObj.dict : null;

    const newDict =
      encoded.kind === 'flate-gray'
        ? pdfDoc.context.obj({
            Type: PDFName.of('XObject'),
            Subtype: PDFName.of('Image'),
            Width: encoded.width,
            Height: encoded.height,
            ColorSpace: PDFName.of('DeviceGray'),
            BitsPerComponent: encoded.bitsPerComponent,
            Filter: PDFName.of('FlateDecode'),
            Length: encoded.bytes.byteLength,
          })
        : pdfDoc.context.obj({
            Type: PDFName.of('XObject'),
            Subtype: PDFName.of('Image'),
            Width: encoded.width,
            Height: encoded.height,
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
  baseBytes: Uint8Array,
  pageCount: number,
  params: CompressionParams,
  rasterPageKind: ImageContentKind,
  codec: PdfImageCodec,
  pass: number,
  onProgress?: (progress: PdfCompressProgress) => void,
): Promise<{ bytes: Uint8Array; imagesRecompressed: number }> {
  const outDoc = await PDFDocument.create();
  const renderScale =
    rasterPageKind === 'lineArt'
      ? lerp(1.35, RASTER_BASE_SCALE, params.level)
      : params.rasterDpiScale;

  for (let p = 1; p <= pageCount; p += 1) {
    onProgress?.({
      stage: pass === 1 ? 'compressing' : 'refining',
      pass,
      done: p - 1,
      total: pageCount,
    });

    const rendered = await codec.renderPdfPage(baseBytes, p, renderScale);
    try {
      const sampleW = Math.min(rendered.handle.width, 320);
      const sampleH = Math.min(rendered.handle.height, 320);
      const sampleRgba = await codec.getRgba(rendered.handle, sampleW, sampleH);
      const pageKind = classifyImageContent(sampleRgba, sampleW, sampleH);

      const encoded = await encodeImageSmart(
        rendered.handle,
        pageKind,
        params,
        'rasterize',
        codec,
        false,
        true,
      );

      const page = outDoc.addPage([rendered.pdfWidth, rendered.pdfHeight]);
      if (encoded.kind === 'flate-gray') {
        const imgDict = outDoc.context.obj({
          Type: PDFName.of('XObject'),
          Subtype: PDFName.of('Image'),
          Width: encoded.width,
          Height: encoded.height,
          ColorSpace: PDFName.of('DeviceGray'),
          BitsPerComponent: encoded.bitsPerComponent,
          Filter: PDFName.of('FlateDecode'),
          Length: encoded.bytes.byteLength,
        });
        const imgRef = outDoc.context.register(PDFRawStream.of(imgDict, encoded.bytes));
        const xObjKey = page.node.newXObject('Im', imgRef);
        page.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(rendered.pdfWidth, 0, 0, rendered.pdfHeight, 0, 0),
          drawObject(xObjKey),
          popGraphicsState(),
        );
      } else {
        const embedded = await outDoc.embedJpg(encoded.bytes);
        page.drawImage(embedded, {
          x: 0,
          y: 0,
          width: rendered.pdfWidth,
          height: rendered.pdfHeight,
        });
      }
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

  const baseBytes = analysis.optimizedBaseBytes ?? originalBytes;

  const runPass = async (params: CompressionParams, pass: number) => {
    if (strategy === 'images') {
      return buildCompressedPdfWithImages(
        baseBytes,
        analysis.images,
        params,
        codec,
        pass,
        onProgress,
      );
    }
    return buildRasterizedPdf(
      baseBytes,
      analysis.pageCount,
      params,
      analysis.rasterPageKind,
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
    if (baseBytes.byteLength < originalBytes.byteLength) {
      return {
        bytes: baseBytes,
        originalSize: originalBytes.byteLength,
        compressedSize: baseBytes.byteLength,
        targetBytes: safeTarget,
        strategy,
        params: currentParams,
        imagesRecompressed: 0,
        passes: passesExecuted,
        hitTarget: baseBytes.byteLength <= safeTarget,
      };
    }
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
