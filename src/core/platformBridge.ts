import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open } from '@tauri-apps/plugin-dialog';

import { translate } from '../i18n';

import {
  FormatId,
  getExtensionFromName,
  isImageFormat,
  normalizeExtension,
} from './formats';
import {
  AssetInlineProgress,
  convertDocumentBytes,
} from './converters/documentEngine';
import {
  pngBytesToIcoBytes,
  rgbaToBmpBytes,
} from './converters/browserImageEncoders';
import {
  imagesToPdfBytes,
  PdfConversionOptions,
  PdfImageInput,
} from './converters/pdfEngine';

export interface SelectedFileItem {
  id: string;
  name: string;
  ext: string;
  size: number;
  path?: string;
  browserFile?: File;
  assetResolver?: (assetRef: string, targetFormat: FormatId) => Promise<string | null>;
  includeRemoteAssets?: boolean;
}

export interface ConvertOutputRecord {
  outputPath: string;
  outputName: string;
  outputSize: number;
  blobUrl?: string;
  mimeType?: string;
  blob?: Blob;
}

export interface ImageOptions {
  quality: number;
  maxWidth: number | null;
  svgScale: number;
}

export interface ConversionJobSettings {
  outputDir: string | null;
  overwrite: boolean;
  image: ImageOptions;
  pdf: PdfConversionOptions;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function makeId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function replaceExt(name: string, newExt: string, suffix = ''): string {
  const idx = name.lastIndexOf('.');
  const stem = idx > 0 ? name.slice(0, idx) : name;
  return `${stem}${suffix}.${newExt}`;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function getMimeForFormat(ext: string): string {
  const clean = ext.trim().replace(/^\./, '').toLowerCase();
  switch (clean) {
    case 'pdf':
      return 'application/pdf';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'md':
    case 'markdown':
      return 'text/markdown;charset=utf-8';
    case 'html':
    case 'htm':
      return 'text/html;charset=utf-8';
    case 'txt':
      return 'text/plain;charset=utf-8';
    case 'rtf':
      return 'application/rtf';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'ico':
      return 'image/x-icon';
    case 'svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

function isIosBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

function triggerBrowserDownload(
  bytes: Uint8Array,
  fileName: string,
  ext: string,
): { blobUrl: string; mimeType: string; blob: Blob } {
  const mimeType = getMimeForFormat(ext);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  return { blobUrl, mimeType, blob };
}

async function convertImageInBrowser(
  file: File,
  targetExt: 'png' | 'jpg' | 'webp' | 'bmp' | 'ico',
  options: ImageOptions,
): Promise<Uint8Array> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(translate('errors.imageDecodeFailed')));
      el.src = url;
    });

    let w = img.naturalWidth || 512;
    let h = img.naturalHeight || 512;
    if (normalizeExtension(getExtensionFromName(file.name)) === 'svg') {
      w = Math.round(w * options.svgScale);
      h = Math.round(h * options.svgScale);
    }
    if (options.maxWidth && w > options.maxWidth) {
      const ratio = options.maxWidth / w;
      w = options.maxWidth;
      h = Math.max(1, Math.round(h * ratio));
    }
    if (targetExt === 'ico' && (w > 256 || h > 256)) {
      const ratio = Math.min(256 / w, 256 / h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(translate('errors.canvasUnavailable'));

    if (targetExt === 'jpg' || targetExt === 'bmp') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(img, 0, 0, w, h);

    if (targetExt === 'bmp') {
      const imageData = ctx.getImageData(0, 0, w, h);
      return rgbaToBmpBytes(imageData.data, w, h);
    }

    const mime =
      targetExt === 'jpg'
        ? 'image/jpeg'
        : targetExt === 'webp'
          ? 'image/webp'
          : 'image/png';
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error(translate('errors.imageEncodeFailed')))),
        mime,
        options.quality / 100,
      );
    });
    const outBytes = new Uint8Array(await blob.arrayBuffer());
    if (targetExt === 'ico') {
      return pngBytesToIcoBytes(outBytes, w, h);
    }
    return outBytes;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function prepareBrowserImageForPdf(
  file: File,
  svgScale: number,
): Promise<PdfImageInput> {
  const norm = normalizeExtension(getExtensionFromName(file.name));
  const raw = new Uint8Array(await file.arrayBuffer());
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(translate('errors.imagePdfLoadFailed')));
      el.src = imgUrl;
    });
    const width = img.naturalWidth || 800;
    const height = img.naturalHeight || 600;
    if (norm === 'jpg' || norm === 'png') {
      return {
        bytes: raw,
        format: norm === 'jpg' ? 'jpeg' : 'png',
        width,
        height,
      };
    }
    const pngBytes = await convertImageInBrowser(file, 'png', {
      quality: 95,
      maxWidth: null,
      svgScale,
    });
    return {
      bytes: pngBytes,
      format: 'png',
      width: norm === 'svg' ? Math.round(width * svgScale) : width,
      height: norm === 'svg' ? Math.round(height * svgScale) : height,
    };
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

export async function inspectTauriPaths(paths: string[]): Promise<SelectedFileItem[]> {
  if (!isTauriRuntime() || paths.length === 0) return [];
  const infos = await invoke<
    Array<{ path: string; name: string; ext: string; size: number }>
  >('inspect_files', { paths });
  return infos.map((info) => ({
    id: makeId(),
    name: info.name,
    ext: info.ext,
    size: info.size,
    path: info.path,
  }));
}

export function filesFromBrowserList(fileList: FileList | File[]): SelectedFileItem[] {
  const arr = Array.from(fileList);
  return arr.map((f) => ({
    id: makeId(),
    name: f.name,
    ext: normalizeExtension(getExtensionFromName(f.name)) ?? getExtensionFromName(f.name),
    size: f.size,
    browserFile: f,
  }));
}

export async function pickFilesDialog(
  multiple: boolean,
  acceptExtensions?: string[],
): Promise<SelectedFileItem[]> {
  const defaultExtensions = [
    'docx',
    'pdf',
    'md',
    'markdown',
    'html',
    'htm',
    'txt',
    'rtf',
    'jpg',
    'jpeg',
    'png',
    'webp',
    'bmp',
    'ico',
    'svg',
  ];
  const extensions =
    acceptExtensions && acceptExtensions.length > 0 ? acceptExtensions : defaultExtensions;

  if (isTauriRuntime()) {
    const selected = await open({
      multiple,
      title: multiple ? translate('dialog.pickMultipleTitle') : translate('dialog.pickSingleTitle'),
      filters: [
        {
          name:
            extensions.length === 1 && extensions[0].toLowerCase() === 'pdf'
              ? 'PDF'
              : translate('dialog.supportedFilesFilter'),
          extensions,
        },
      ],
    });
    if (!selected) return [];
    const paths = Array.isArray(selected) ? selected : [selected];
    return inspectTauriPaths(paths);
  }

  return new Promise<SelectedFileItem[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = multiple;
    if (!isIosBrowser()) {
      input.accept = extensions.map((ext) => `.${ext.replace(/^\./, '').toLowerCase()}`).join(',');
    }
    input.onchange = () => {
      const files = input.files ? filesFromBrowserList(input.files) : [];
      resolve(files);
    };
    input.click();
  });
}

export async function pickOutputDirectory(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    directory: true,
    multiple: false,
    title: translate('dialog.outputDirTitle'),
  });
  return typeof selected === 'string' ? selected : null;
}

export async function getDefaultOutputDir(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>('get_default_output_dir');
  } catch {
    return null;
  }
}

async function saveOutputBytesInTauri(
  fileName: string,
  targetExt: string,
  bytes: Uint8Array,
  settings: ConversionJobSettings,
  suffix: string | null = null,
): Promise<ConvertOutputRecord> {
  return invoke<ConvertOutputRecord>('save_converted_bytes', {
    fileName,
    targetExt,
    bytes: Array.from(bytes),
    outputDir: settings.outputDir,
    overwrite: settings.overwrite,
    suffix,
  });
}

export async function subscribeTauriFileDrop(
  onDrop: (items: SelectedFileItem[]) => void,
  onDragHover: (hovering: boolean) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const webview = getCurrentWebview();
  const unlisten = await webview.onDragDropEvent(async (event) => {
    if (event.payload.type === 'enter' || event.payload.type === 'over') {
      onDragHover(true);
    } else if (event.payload.type === 'leave') {
      onDragHover(false);
    } else if (event.payload.type === 'drop') {
      onDragHover(false);
      const items = await inspectTauriPaths(event.payload.paths);
      if (items.length > 0) {
        onDrop(items);
      }
    }
  });
  return unlisten;
}

export async function readSourceBytes(item: SelectedFileItem): Promise<Uint8Array> {
  if (isTauriRuntime() && item.path) {
    const buf = await invoke<ArrayBuffer>('read_file_bytes', { path: item.path });
    return new Uint8Array(buf);
  }
  if (item.browserFile) {
    return new Uint8Array(await item.browserFile.arrayBuffer());
  }
  throw new Error(translate('errors.sourceUnavailable'));
}

export async function saveOutputFileBytes(
  sourceItem: SelectedFileItem,
  targetExt: FormatId,
  bytes: Uint8Array,
  settings: ConversionJobSettings,
  suffix = '',
): Promise<ConvertOutputRecord> {
  const inTauri = isTauriRuntime();
  const hasLocalSource = inTauri && Boolean(sourceItem.path);
  const optSuffix = suffix || null;

  if (hasLocalSource && sourceItem.path) {
    return invoke<{
      outputPath: string;
      outputName: string;
      outputSize: number;
    }>('write_converted_file', {
      sourcePath: sourceItem.path,
      targetExt,
      bytes: Array.from(bytes),
      outputDir: settings.outputDir,
      overwrite: settings.overwrite,
      suffix: optSuffix,
    });
  }
  if (inTauri) {
    return saveOutputBytesInTauri(sourceItem.name, targetExt, bytes, settings, optSuffix);
  }
  const outName = replaceExt(sourceItem.name, targetExt, suffix);
  const dl = triggerBrowserDownload(bytes, outName, targetExt);
  return {
    outputPath: outName,
    outputName: outName,
    outputSize: bytes.byteLength,
    blobUrl: dl.blobUrl,
    mimeType: dl.mimeType,
    blob: dl.blob,
  };
}

export async function convertSingleItem(
  item: SelectedFileItem,
  targetFormat: FormatId,
  settings: ConversionJobSettings,
  onAssetProgress?: (progress: AssetInlineProgress) => void,
): Promise<ConvertOutputRecord[]> {
  const sourceNorm = normalizeExtension(item.ext);
  if (!sourceNorm) {
    throw new Error(translate('errors.unsupportedSourceExt', { ext: item.ext }));
  }

  const inTauri = isTauriRuntime();
  const hasLocalSource = inTauri && Boolean(item.path);

  if (
    isImageFormat(sourceNorm) &&
    (targetFormat === 'png' ||
      targetFormat === 'jpg' ||
      targetFormat === 'webp' ||
      targetFormat === 'bmp' ||
      targetFormat === 'ico')
  ) {
    if (hasLocalSource && item.path) {
      const res = await invoke<{
        outputPath: string;
        outputName: string;
        outputSize: number;
      }>('convert_image_file', {
        sourcePath: item.path,
        targetExt: targetFormat,
        options: {
          quality: settings.image.quality,
          maxWidth: settings.image.maxWidth,
          svgScale: settings.image.svgScale,
        },
        outputDir: settings.outputDir,
        overwrite: settings.overwrite,
      });
      return [res];
    }

    if (!item.browserFile) throw new Error(translate('errors.fileUnavailable'));
    const outBytes = await convertImageInBrowser(
      item.browserFile,
      targetFormat,
      settings.image,
    );
    if (inTauri) {
      const saved = await saveOutputBytesInTauri(item.name, targetFormat, outBytes, settings);
      return [saved];
    }
    const outName = replaceExt(item.name, targetFormat);
    const dl = triggerBrowserDownload(outBytes, outName, targetFormat);
    return [
      {
        outputPath: outName,
        outputName: outName,
        outputSize: outBytes.byteLength,
        blobUrl: dl.blobUrl,
        mimeType: dl.mimeType,
        blob: dl.blob,
      },
    ];
  }

  if (isImageFormat(sourceNorm) && targetFormat === 'pdf') {
    let prepared: PdfImageInput;
    if (hasLocalSource && item.path) {
      const res = await invoke<{
        dataBase64: string;
        format: 'png' | 'jpeg';
        width: number;
        height: number;
      }>('prepare_image_for_pdf_cmd', {
        sourcePath: item.path,
        svgScale: settings.image.svgScale,
      });
      prepared = {
        bytes: base64ToUint8Array(res.dataBase64),
        format: res.format,
        width: res.width,
        height: res.height,
      };
    } else if (item.browserFile) {
      prepared = await prepareBrowserImageForPdf(item.browserFile, settings.image.svgScale);
    } else {
      throw new Error(translate('errors.fileUnavailable'));
    }

    const pdfBytes = await imagesToPdfBytes([prepared], settings.pdf);
    if (hasLocalSource && item.path) {
      const saved = await invoke<{
        outputPath: string;
        outputName: string;
        outputSize: number;
      }>('write_converted_file', {
        sourcePath: item.path,
        targetExt: 'pdf',
        bytes: Array.from(pdfBytes),
        outputDir: settings.outputDir,
        overwrite: settings.overwrite,
        suffix: null,
      });
      return [saved];
    }
    if (inTauri) {
      const saved = await saveOutputBytesInTauri(item.name, 'pdf', pdfBytes, settings);
      return [saved];
    }
    const outName = replaceExt(item.name, 'pdf');
    const dl = triggerBrowserDownload(pdfBytes, outName, 'pdf');
    return [
      {
        outputPath: outName,
        outputName: outName,
        outputSize: pdfBytes.byteLength,
        blobUrl: dl.blobUrl,
        mimeType: dl.mimeType,
        blob: dl.blob,
      },
    ];
  }

  const sourceBytes = await readSourceBytes(item);
  const title = item.name.replace(/\.[^.]+$/, '');
  const resolveAsset = item.assetResolver
    ? (assetRef: string) => item.assetResolver!(assetRef, targetFormat)
    : hasLocalSource && item.path
      ? (assetRef: string) =>
          invoke<string | null>('resolve_local_asset_data_uri', {
            sourcePath: item.path,
            assetRef,
          })
      : undefined;
  const outputs = await convertDocumentBytes(
    sourceBytes,
    sourceNorm,
    targetFormat,
    title,
    settings.pdf,
    resolveAsset,
    {
      includeRemote: Boolean(item.includeRemoteAssets),
      onProgress: onAssetProgress,
    },
  );

  const records: ConvertOutputRecord[] = [];
  for (const out of outputs) {
    if (hasLocalSource && item.path) {
      const saved = await invoke<{
        outputPath: string;
        outputName: string;
        outputSize: number;
      }>('write_converted_file', {
        sourcePath: item.path,
        targetExt: out.ext,
        bytes: Array.from(out.bytes),
        outputDir: settings.outputDir,
        overwrite: settings.overwrite,
        suffix: out.suffix ?? null,
      });
      records.push(saved);
    } else if (inTauri) {
      const saved = await saveOutputBytesInTauri(
        item.name,
        out.ext,
        out.bytes,
        settings,
        out.suffix ?? null,
      );
      records.push(saved);
    } else {
      const outName = replaceExt(item.name, out.ext, out.suffix ?? '');
      const dl = triggerBrowserDownload(out.bytes, outName, out.ext);
      records.push({
        outputPath: outName,
        outputName: outName,
        outputSize: out.bytes.byteLength,
        blobUrl: dl.blobUrl,
        mimeType: dl.mimeType,
        blob: dl.blob,
      });
    }
  }

  return records;
}

export async function mergeImagesToSinglePdf(
  items: SelectedFileItem[],
  settings: ConversionJobSettings,
): Promise<ConvertOutputRecord> {
  if (items.length === 0) throw new Error(translate('errors.noImagesToMerge'));

  const preparedImages: PdfImageInput[] = [];
  for (const item of items) {
    if (isTauriRuntime() && item.path) {
      const res = await invoke<{
        dataBase64: string;
        format: 'png' | 'jpeg';
        width: number;
        height: number;
      }>('prepare_image_for_pdf_cmd', {
        sourcePath: item.path,
        svgScale: settings.image.svgScale,
      });
      preparedImages.push({
        bytes: base64ToUint8Array(res.dataBase64),
        format: res.format,
        width: res.width,
        height: res.height,
      });
    } else if (item.browserFile) {
      preparedImages.push(
        await prepareBrowserImageForPdf(item.browserFile, settings.image.svgScale),
      );
    }
  }

  const pdfBytes = await imagesToPdfBytes(preparedImages, settings.pdf);
  const first = items[0];
  if (isTauriRuntime() && first.path) {
    return invoke<{
      outputPath: string;
      outputName: string;
      outputSize: number;
    }>('write_converted_file', {
      sourcePath: first.path,
      targetExt: 'pdf',
      bytes: Array.from(pdfBytes),
      outputDir: settings.outputDir,
      overwrite: settings.overwrite,
      suffix: '_merged',
    });
  }

  const outName = replaceExt(first.name, 'pdf', '_merged');
  const dl = triggerBrowserDownload(pdfBytes, outName, 'pdf');
  return {
    outputPath: outName,
    outputName: outName,
    outputSize: pdfBytes.byteLength,
    blobUrl: dl.blobUrl,
    mimeType: dl.mimeType,
    blob: dl.blob,
  };
}

export function downloadConvertedFile(record: ConvertOutputRecord): void {
  if (!record.blobUrl) return;
  const a = document.createElement('a');
  a.href = record.blobUrl;
  a.download = record.outputName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function canShareFile(record: ConvertOutputRecord): boolean {
  if (
    isTauriRuntime() ||
    !record.blob ||
    typeof navigator === 'undefined' ||
    typeof navigator.share !== 'function' ||
    typeof navigator.canShare !== 'function'
  ) {
    return false;
  }
  try {
    const file = new File([record.blob], record.outputName, {
      type: record.mimeType || 'application/octet-stream',
    });
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export async function shareConvertedFile(record: ConvertOutputRecord): Promise<void> {
  if (!record.blob || typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return;
  }
  const file = new File([record.blob], record.outputName, {
    type: record.mimeType || 'application/octet-stream',
  });
  await navigator.share({
    files: [file],
    title: record.outputName,
  });
}

export async function openConvertedFile(record: ConvertOutputRecord): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('open_output_file', { path: record.outputPath });
  } else if (record.blobUrl) {
    window.open(record.blobUrl, '_blank', 'noopener,noreferrer');
  }
}

export async function revealConvertedFile(record: ConvertOutputRecord): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('reveal_in_folder', { path: record.outputPath });
  }
}
