import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  Minimize2,
  MoveHorizontal,
  RefreshCw,
  Share2,
  X,
} from 'lucide-react';
import { FormatId, formatBytes, normalizeExtension } from '../core/formats';
import {
  CompressionStrategy,
  PdfCompressProgress,
  PdfCompressResult,
  PdfCompressionAnalysis,
  PreviewRenderResult,
  analyzePdfForCompression,
  compressPdfToTargetSize,
  disposePdfAnalysis,
  ensureRasterizeCalibration,
  renderOriginalPreviewBlob,
  renderPreviewAtParams,
  solveParamsForTargetSize,
} from '../core/converters/pdfCompressor';
import {
  ConversionJobSettings,
  ConvertOutputRecord,
  SelectedFileItem,
  canShareFile,
  downloadConvertedFile,
  isTauriRuntime,
  openConvertedFile,
  pickFilesDialog,
  pickOutputDirectory,
  readSourceBytes,
  revealConvertedFile,
  saveOutputFileBytes,
  shareConvertedFile,
} from '../core/platformBridge';
import { useI18n } from '../i18n';
import { DropZone } from './DropZone';
import { FormatBadge } from './FormatBadge';

interface CompressModeProps {
  settings: ConversionJobSettings;
  onUpdateSettings: React.Dispatch<React.SetStateAction<ConversionJobSettings>>;
  isExternalDragHover: boolean;
  externalDroppedFile: SelectedFileItem | null;
  onConsumeDroppedFile: () => void;
  onRecordHistory: (sourceName: string, targetExt: FormatId, outputs: ConvertOutputRecord[]) => void;
}

type PreviewViewMode = 'split' | 'compressed' | 'original';

interface PresetChip {
  key: string;
  label: string;
  bytes: number;
}

function getQualityMeta(
  jpegQuality: number,
  t: ReturnType<typeof useI18n>['t'],
  codecKind?: 'jpeg' | 'flate-gray',
  bitsPerComponent?: 1 | 2 | 4 | 8,
): { label: string; color: string; bg: string; border: string } {
  if (codecKind === 'flate-gray') {
    if ((bitsPerComponent ?? 4) >= 4) {
      return {
        label: t('compress.qualityHigh'),
        color: 'var(--success)',
        bg: 'var(--success-soft)',
        border: 'var(--success-border)',
      };
    }
    if (bitsPerComponent === 2) {
      return {
        label: t('compress.qualityGood'),
        color: 'var(--img-accent)',
        bg: 'var(--img-soft)',
        border: 'var(--img-border)',
      };
    }
    return {
      label: t('compress.qualityMedium'),
      color: 'var(--doc-accent)',
      bg: 'var(--doc-soft)',
      border: 'var(--doc-border)',
    };
  }

  if (jpegQuality >= 0.78) {
    return {
      label: t('compress.qualityHigh'),
      color: 'var(--success)',
      bg: 'var(--success-soft)',
      border: 'var(--success-border)',
    };
  }
  if (jpegQuality >= 0.58) {
    return {
      label: t('compress.qualityGood'),
      color: 'var(--img-accent)',
      bg: 'var(--img-soft)',
      border: 'var(--img-border)',
    };
  }
  if (jpegQuality >= 0.38) {
    return {
      label: t('compress.qualityMedium'),
      color: 'var(--doc-accent)',
      bg: 'var(--doc-soft)',
      border: 'var(--doc-border)',
    };
  }
  return {
    label: t('compress.qualityLow'),
    color: 'var(--error)',
    bg: 'var(--error-soft)',
    border: 'var(--error-border)',
  };
}

function formatReductionPercent(originalBytes: number, newBytes: number): string {
  if (originalBytes <= 0 || newBytes >= originalBytes) return '0%';
  const pct = Math.round(((originalBytes - newBytes) / originalBytes) * 100);
  if (pct >= 100) return '−99%';
  return `−${Math.max(1, pct)}%`;
}

export const CompressMode: React.FC<CompressModeProps> = ({
  settings,
  onUpdateSettings,
  isExternalDragHover,
  externalDroppedFile,
  onConsumeDroppedFile,
  onRecordHistory,
}) => {
  const { locale, t } = useI18n();

  const [file, setFile] = useState<SelectedFileItem | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [analysis, setAnalysis] = useState<PdfCompressionAnalysis | null>(null);
  const [analyzeStatus, setAnalyzeStatus] = useState<'idle' | 'analyzing' | 'ready' | 'error'>('idle');
  const [analyzeError, setAnalyzeError] = useState('');

  const [strategy, setStrategy] = useState<CompressionStrategy>('images');
  const [calibratingRaster, setCalibratingRaster] = useState(false);
  const [targetBytes, setTargetBytes] = useState(0);
  const [targetInputText, setTargetInputText] = useState('');

  const [selectedImageIdx, setSelectedImageIdx] = useState(0);
  const [previewView, setPreviewView] = useState<PreviewViewMode>('split');
  const [zoomActual, setZoomActual] = useState(false);
  const [splitPos, setSplitPos] = useState(50);

  const [originalPreviewUrl, setOriginalPreviewUrl] = useState<string | null>(null);
  const [compressedPreviewUrl, setCompressedPreviewUrl] = useState<string | null>(null);
  const [previewStats, setPreviewStats] = useState<PreviewRenderResult | null>(null);
  const [previewUpdating, setPreviewUpdating] = useState(false);

  const [compressStatus, setCompressStatus] = useState<'idle' | 'compressing' | 'done' | 'error'>('idle');
  const [compressProgress, setCompressProgress] = useState<PdfCompressProgress | null>(null);
  const [compressError, setCompressError] = useState('');
  const [compressResult, setCompressResult] = useState<PdfCompressResult | null>(null);
  const [outputRecord, setOutputRecord] = useState<ConvertOutputRecord | null>(null);
  const [actionError, setActionError] = useState('');

  const analysisRef = useRef<PdfCompressionAnalysis | null>(null);
  const originalPreviewCacheRef = useRef<Map<string, string>>(new Map());
  const compressedPreviewUrlRef = useRef<string | null>(null);
  const loadTokenRef = useRef(0);
  const splitFrameRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef(false);

  const activeBounds = analysis
    ? analysis.bounds[strategy]
    : { minBytes: 0, maxBytes: 0, canCompress: false };

  const useMbUnit = activeBounds.maxBytes >= 1024 * 1024;
  const unitLabel = useMbUnit ? t('units.mb') : t('units.kb');
  const unitDivisor = useMbUnit ? 1024 * 1024 : 1024;

  const syncTargetInputFromBytes = useCallback(
    (bytes: number, maxRangeBytes: number) => {
      const inMb = maxRangeBytes >= 1024 * 1024;
      const div = inMb ? 1024 * 1024 : 1024;
      const formatted = inMb ? (bytes / div).toFixed(2) : Math.round(bytes / div).toString();
      setTargetInputText(formatted);
    },
    [],
  );

  const cleanupResources = useCallback(() => {
    for (const url of originalPreviewCacheRef.current.values()) {
      URL.revokeObjectURL(url);
    }
    originalPreviewCacheRef.current.clear();
    if (compressedPreviewUrlRef.current) {
      URL.revokeObjectURL(compressedPreviewUrlRef.current);
      compressedPreviewUrlRef.current = null;
    }
    setOriginalPreviewUrl(null);
    setCompressedPreviewUrl(null);
    setPreviewStats(null);
    if (analysisRef.current) {
      disposePdfAnalysis(analysisRef.current);
      analysisRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      loadTokenRef.current += 1;
      cleanupResources();
    };
  }, [cleanupResources]);

  const handleLoadFile = useCallback(
    async (item: SelectedFileItem) => {
      const norm = normalizeExtension(item.ext);
      if (norm !== 'pdf') {
        setAnalyzeError(t('compress.onlyPdfError'));
        setAnalyzeStatus('error');
        return;
      }

      const token = ++loadTokenRef.current;
      cleanupResources();
      setFile(item);
      setPdfBytes(null);
      setAnalysis(null);
      setAnalyzeStatus('analyzing');
      setAnalyzeError('');
      setCompressStatus('idle');
      setCompressError('');
      setCompressResult(null);
      setOutputRecord(null);
      setActionError('');
      setCompressProgress(null);
      setSelectedImageIdx(0);
      setSplitPos(50);

      try {
        const bytes = await readSourceBytes(item);
        if (loadTokenRef.current !== token) return;
        const analyzed = await analyzePdfForCompression(bytes);
        if (loadTokenRef.current !== token) {
          disposePdfAnalysis(analyzed);
          return;
        }

        analysisRef.current = analyzed;
        setPdfBytes(bytes);
        setAnalysis(analyzed);
        setStrategy(analyzed.defaultStrategy);

        const defaultBounds = analyzed.bounds[analyzed.defaultStrategy];
        const halfOrig = Math.round(analyzed.originalSize * 0.5);
        const initialTarget =
          halfOrig < defaultBounds.maxBytes && halfOrig > defaultBounds.minBytes
            ? halfOrig
            : Math.round(
                defaultBounds.minBytes +
                  (defaultBounds.maxBytes - defaultBounds.minBytes) * 0.62,
              );
        setTargetBytes(initialTarget);
        syncTargetInputFromBytes(initialTarget, defaultBounds.maxBytes);
        setAnalyzeStatus('ready');
      } catch (err) {
        if (loadTokenRef.current !== token) return;
        setAnalyzeStatus('error');
        setAnalyzeError(err instanceof Error ? err.message : t('compress.analyzeErrorFallback'));
      }
    },
    [cleanupResources, syncTargetInputFromBytes, t],
  );

  useEffect(() => {
    if (externalDroppedFile) {
      void handleLoadFile(externalDroppedFile);
      onConsumeDroppedFile();
    }
  }, [externalDroppedFile, handleLoadFile, onConsumeDroppedFile]);

  const handleReplace = async () => {
    const picked = await pickFilesDialog(false, ['pdf']);
    if (picked[0]) {
      void handleLoadFile(picked[0]);
    }
  };

  const handleReset = () => {
    loadTokenRef.current += 1;
    cleanupResources();
    setFile(null);
    setPdfBytes(null);
    setAnalysis(null);
    setAnalyzeStatus('idle');
    setAnalyzeError('');
    setCompressStatus('idle');
    setCompressError('');
    setCompressResult(null);
    setOutputRecord(null);
    setActionError('');
    setCompressProgress(null);
    setSelectedImageIdx(0);
  };

  const handleStrategyChange = async (next: CompressionStrategy) => {
    if (!analysis || !pdfBytes || next === strategy || calibratingRaster) return;

    let activeAnalysis = analysis;
    if (next === 'rasterize' && !analysis.rasterPreviewSource) {
      setCalibratingRaster(true);
      try {
        activeAnalysis = await ensureRasterizeCalibration(analysis.optimizedBaseBytes, analysis);
        analysisRef.current = activeAnalysis;
        setAnalysis(activeAnalysis);
      } catch (err) {
        setCompressError(err instanceof Error ? err.message : t('compress.analyzeErrorFallback'));
        setCalibratingRaster(false);
        return;
      } finally {
        setCalibratingRaster(false);
      }
    }

    setStrategy(next);
    setCompressStatus('idle');
    setCompressError('');
    const b = activeAnalysis.bounds[next];
    const clampedTarget = Math.round(Math.min(b.maxBytes, Math.max(b.minBytes, targetBytes)));
    setTargetBytes(clampedTarget);
    syncTargetInputFromBytes(clampedTarget, b.maxBytes);
  };

  const activeCurve = analysis ? analysis.curves[strategy] : [];

  const solved = useMemo(
    () => solveParamsForTargetSize(activeCurve, targetBytes),
    [activeCurve, targetBytes],
  );

  const activePreviewDescriptor = useMemo(() => {
    if (!analysis) return null;
    if (strategy === 'images' && analysis.images.length > 0) {
      const idx = Math.min(selectedImageIdx, analysis.images.length - 1);
      const img = analysis.images[idx];
      return {
        cacheKey: `img_${img.id}`,
        handle: img.decodedSource,
        originalBytes: img.originalStreamBytes,
        width: img.width,
        height: img.height,
        contentKind: img.contentKind,
      };
    }
    if (analysis.rasterPreviewSource) {
      return {
        cacheKey: 'page_1_raster',
        handle: analysis.rasterPreviewSource,
        originalBytes: Math.round(analysis.originalSize / Math.max(1, analysis.pageCount)),
        width: analysis.rasterPreviewSource.width,
        height: analysis.rasterPreviewSource.height,
        contentKind: analysis.rasterPageKind,
      };
    }
    return null;
  }, [analysis, selectedImageIdx, strategy]);

  // Load original preview URL (cached per image)
  useEffect(() => {
    if (!activePreviewDescriptor) {
      setOriginalPreviewUrl(null);
      return;
    }

    const cached = originalPreviewCacheRef.current.get(activePreviewDescriptor.cacheKey);
    if (cached) {
      setOriginalPreviewUrl(cached);
      return;
    }

    let cancelled = false;
    renderOriginalPreviewBlob(activePreviewDescriptor.handle)
      .then((blob) => {
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        originalPreviewCacheRef.current.set(activePreviewDescriptor.cacheKey, url);
        setOriginalPreviewUrl(url);
      })
      .catch(() => {
        if (!cancelled) setOriginalPreviewUrl(null);
      });

    return () => {
      cancelled = true;
    };
  }, [activePreviewDescriptor]);

  // Debounced live compressed preview render
  useEffect(() => {
    if (!activePreviewDescriptor || !analysis) {
      setPreviewStats(null);
      return;
    }

    let cancelled = false;
    setPreviewUpdating(true);
    const timer = window.setTimeout(() => {
      renderPreviewAtParams(
        activePreviewDescriptor.handle,
        activePreviewDescriptor.originalBytes,
        solved.params,
        strategy,
        undefined,
        activePreviewDescriptor.contentKind,
      )
        .then((res) => {
          if (cancelled) return;
          const nextUrl = URL.createObjectURL(res.compressedBlob);
          const prevUrl = compressedPreviewUrlRef.current;
          compressedPreviewUrlRef.current = nextUrl;
          setCompressedPreviewUrl(nextUrl);
          setPreviewStats(res);
          setPreviewUpdating(false);
          if (prevUrl) {
            window.setTimeout(() => URL.revokeObjectURL(prevUrl), 120);
          }
        })
        .catch(() => {
          if (!cancelled) setPreviewUpdating(false);
        });
    }, 55);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activePreviewDescriptor, analysis, solved.params, strategy]);

  const presetChips = useMemo<PresetChip[]>(() => {
    if (!analysis || !activeBounds.canCompress) return [];
    const { minBytes, maxBytes } = activeBounds;
    const span = maxBytes - minBytes;
    const orig = analysis.originalSize;
    const chips: PresetChip[] = [];

    chips.push({ key: 'min', label: t('compress.presetMin'), bytes: minBytes });

    const percentTargets = [
      { key: 'p25', label: '−75%', bytes: Math.round(orig * 0.25) },
      { key: 'p50', label: '−50%', bytes: Math.round(orig * 0.5) },
      { key: 'p75', label: '−25%', bytes: Math.round(orig * 0.75) },
    ];
    for (const pt of percentTargets) {
      if (pt.bytes > minBytes + span * 0.1 && pt.bytes < maxBytes - span * 0.08) {
        chips.push(pt);
      }
    }

    // If most original-based percentages fall outside the achievable range (e.g. PNG→JPEG),
    // populate meaningful evenly spaced presets inside [minBytes, maxBytes].
    if (chips.length < 3 && span > 8192) {
      chips.push({
        key: 'compact',
        label: t('compress.presetCompact'),
        bytes: Math.round(minBytes + span * 0.28),
      });
      chips.push({
        key: 'balanced',
        label: t('compress.presetBalanced'),
        bytes: Math.round(minBytes + span * 0.62),
      });
      chips.push({
        key: 'maxq',
        label: t('compress.presetMaxQuality'),
        bytes: maxBytes,
      });
      return chips;
    }

    const capValues = [500 * 1024, 1024 * 1024, 2 * 1024 * 1024, 5 * 1024 * 1024, 10 * 1024 * 1024];
    for (const cap of capValues) {
      if (cap > minBytes * 1.08 && cap < maxBytes * 0.95 && chips.length < 5) {
        const capLabel =
          cap >= 1024 * 1024
            ? `${Math.round(cap / (1024 * 1024))} ${t('units.mb')}`
            : `${Math.round(cap / 1024)} ${t('units.kb')}`;
        chips.push({
          key: `cap_${cap}`,
          label: t('compress.presetCap', { size: capLabel }),
          bytes: cap,
        });
      }
    }

    return chips;
  }, [activeBounds, analysis, t]);

  const handleSliderChange = (nextBytes: number) => {
    if (!analysis) return;
    const clamped = Math.round(Math.min(activeBounds.maxBytes, Math.max(activeBounds.minBytes, nextBytes)));
    setTargetBytes(clamped);
    syncTargetInputFromBytes(clamped, activeBounds.maxBytes);
    if (compressStatus === 'done' || compressStatus === 'error') {
      setCompressStatus('idle');
      setCompressError('');
    }
  };

  const handleTargetInputCommit = () => {
    if (!analysis) return;
    const parsed = parseFloat(targetInputText.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      syncTargetInputFromBytes(targetBytes, activeBounds.maxBytes);
      return;
    }
    const rawBytes = Math.round(parsed * unitDivisor);
    const clamped = Math.min(activeBounds.maxBytes, Math.max(activeBounds.minBytes, rawBytes));
    setTargetBytes(clamped);
    syncTargetInputFromBytes(clamped, activeBounds.maxBytes);
    if (compressStatus === 'done' || compressStatus === 'error') {
      setCompressStatus('idle');
      setCompressError('');
    }
  };

  const handleCompress = async () => {
    if (!file || !pdfBytes || !analysis || compressStatus === 'compressing') return;
    setCompressStatus('compressing');
    setCompressError('');
    setActionError('');
    setCompressResult(null);
    setOutputRecord(null);
    setCompressProgress({ stage: 'preparing', pass: 1, done: 0, total: analysis.images.length || analysis.pageCount });

    try {
      const result = await compressPdfToTargetSize(
        pdfBytes,
        analysis,
        strategy,
        targetBytes,
        undefined,
        (prog) => setCompressProgress(prog),
      );

      const saved = await saveOutputFileBytes(
        file,
        'pdf',
        result.bytes,
        settings,
        '_compressed',
      );
      setCompressResult(result);
      setOutputRecord(saved);
      setCompressStatus('done');
      onRecordHistory(file.name, 'pdf', [saved]);
    } catch (err) {
      setCompressStatus('error');
      setCompressError(err instanceof Error ? err.message : t('compress.compressErrorFallback'));
    }
  };

  const handleChooseDir = async () => {
    const dir = await pickOutputDirectory();
    if (dir) {
      onUpdateSettings((prev) => ({ ...prev, outputDir: dir }));
    }
  };

  const handleOpenOutput = async () => {
    if (!outputRecord) return;
    setActionError('');
    try {
      await openConvertedFile(outputRecord);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevealOutput = async () => {
    if (!outputRecord) return;
    setActionError('');
    try {
      await revealConvertedFile(outputRecord);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleShareOutput = async () => {
    if (!outputRecord) return;
    setActionError('');
    try {
      await shareConvertedFile(outputRecord);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const updateSplitFromClientX = (clientX: number) => {
    const el = splitFrameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPos(Math.min(98, Math.max(2, pct)));
  };

  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (previewView !== 'split' || zoomActual) return;
    draggingSplitRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateSplitFromClientX(e.clientX);
  };

  const handleSplitPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSplitRef.current) return;
    updateSplitFromClientX(e.clientX);
  };

  const handleSplitPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSplitRef.current) return;
    draggingSplitRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release failures
    }
  };

  const sliderProgressPercent =
    activeBounds.maxBytes > activeBounds.minBytes
      ? ((targetBytes - activeBounds.minBytes) / (activeBounds.maxBytes - activeBounds.minBytes)) * 100
      : 100;

  const qualityMeta = getQualityMeta(
    solved.params.jpegQuality,
    t,
    previewStats?.codecKind,
    previewStats?.bitsPerComponent,
  );
  const progressText = compressProgress
    ? compressProgress.stage === 'preparing'
      ? t('compress.stagePreparing')
      : compressProgress.stage === 'saving'
        ? t('compress.stageSaving')
        : compressProgress.stage === 'refining'
          ? t('compress.stageRefining', { pass: compressProgress.pass })
          : t('compress.stageCompressing', {
              done: Math.min(compressProgress.done + 1, Math.max(1, compressProgress.total)),
              total: Math.max(1, compressProgress.total),
            })
    : '';

  const progressRatio =
    compressProgress && compressProgress.total > 0
      ? Math.min(100, Math.max(8, Math.round((compressProgress.done / compressProgress.total) * 100)))
      : 35;

  const showImageSwitcher = strategy === 'images' && analysis !== null && analysis.images.length > 1;
  const effectiveScalePercent = previewStats
    ? Math.round((previewStats.outputWidth / Math.max(1, previewStats.originalWidth)) * 100)
    : Math.round(
        (strategy === 'rasterize'
          ? Math.min(1, solved.params.rasterDpiScale / 2.0)
          : solved.params.imageScale) * 100,
      );
  const codecDisplayLabel =
    previewStats?.codecKind === 'flate-gray'
      ? t('compress.codecLineArt', { bpc: previewStats.bitsPerComponent })
      : t('compress.codecJpeg', { q: Math.round(solved.params.jpegQuality * 100) });

  return (
    <section
      className={`mx-auto w-full px-4 py-6 sm:px-6 sm:py-10 ${
        analyzeStatus === 'ready' ? 'max-w-5xl' : 'max-w-2xl'
      }`}
    >
      {/* Header */}
      <div className="mb-6 text-center">
        <div className="mb-3 inline-flex flex-wrap items-center justify-center gap-2">
          <span
            className="font-mono-tabular inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
            style={{
              color: 'var(--doc-accent)',
              backgroundColor: 'var(--doc-soft)',
              borderColor: 'var(--doc-border)',
            }}
          >
            <Minimize2 className="h-3 w-3" />
            {t('compress.onlyPdfBadge')}
          </span>
          <span className="text-[11px] text-[var(--ink-muted)]">
            {t('compress.moreFormatsSoon')}
          </span>
        </div>

        <h1 className="font-display text-2xl font-semibold text-[var(--ink-primary)] sm:text-3xl">
          {t('compress.title')}
        </h1>
        <p className="mx-auto mt-2 max-w-2xl text-sm text-[var(--ink-secondary)]">
          {t('compress.subtitle')}
        </p>
      </div>

      {/* Empty State */}
      {!file && (
        <div className="surface-elevated rounded-3xl p-4 sm:p-6">
          <DropZone
            multiple={false}
            acceptExtensions={['pdf']}
            formatTags={['PDF']}
            customPrompt={t('compress.dropPrompt')}
            customHint={t('compress.dropHint')}
            isExternalDragHover={isExternalDragHover}
            onFilesAdded={(items) => {
              if (items[0]) void handleLoadFile(items[0]);
            }}
          />

          {analyzeStatus === 'error' && analyzeError && (
            <div
              className="mt-4 flex items-start gap-2.5 rounded-2xl border p-3.5 text-sm"
              style={{
                backgroundColor: 'var(--error-soft)',
                borderColor: 'var(--error-border)',
                color: 'var(--ink-primary)',
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--error)]" />
              <span>{analyzeError}</span>
            </div>
          )}
        </div>
      )}

      {/* Analyzing State */}
      {file && analyzeStatus === 'analyzing' && (
        <div className="surface-elevated rounded-3xl p-6 sm:p-8">
          <div className="surface-recessed flex items-center gap-3 rounded-2xl p-4">
            <FormatBadge ext="pdf" size="lg" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-[var(--ink-primary)]" title={file.name}>
                {file.name}
              </p>
              <p className="font-mono-tabular text-xs text-[var(--ink-secondary)]">
                {formatBytes(file.size, locale)}
              </p>
            </div>
          </div>

          <div className="mt-6 flex items-center justify-center gap-2.5 text-sm text-[var(--ink-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
            <span>{t('compress.analyzing')}</span>
          </div>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-recessed)]">
            <div className="h-full w-2/3 animate-pulse rounded-full bg-[var(--accent-primary)]" />
          </div>
        </div>
      )}

      {/* Analysis Error State (when file loaded) */}
      {file && analyzeStatus === 'error' && (
        <div className="surface-elevated rounded-3xl p-6 sm:p-7">
          <div
            className="flex items-start gap-2.5 rounded-2xl border p-4 text-sm"
            style={{
              backgroundColor: 'var(--error-soft)',
              borderColor: 'var(--error-border)',
              color: 'var(--ink-primary)',
            }}
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--error)]" />
            <span>{analyzeError || t('compress.analyzeErrorFallback')}</span>
          </div>
          <div className="mt-5 flex justify-center">
            <button
              type="button"
              onClick={handleReplace}
              className="interactive-btn btn-secondary inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium"
            >
              <RefreshCw className="h-4 w-4" />
              {t('compress.replace')}
            </button>
          </div>
        </div>
      )}

      {/* Main Loaded Workspace */}
      {file && analysis && analyzeStatus === 'ready' && (
        <div className="space-y-5">
          {/* Top File Summary Strip */}
          <div className="surface-elevated flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
            <div className="flex min-w-0 items-center gap-3">
              <FormatBadge ext="pdf" size="lg" />
              <div className="min-w-0">
                <p
                  className="truncate text-sm font-semibold text-[var(--ink-primary)] sm:text-base"
                  title={file.name}
                >
                  {file.name}
                </p>
                <div className="font-mono-tabular mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--ink-secondary)]">
                  <span>{formatBytes(analysis.originalSize, locale)}</span>
                  <span className="text-[var(--ink-muted)]">•</span>
                  <span>{t('compress.pagesCount', { count: analysis.pageCount })}</span>
                  <span className="text-[var(--ink-muted)]">•</span>
                  <span
                    style={{
                      color:
                        analysis.images.length > 0 ? 'var(--img-accent)' : 'var(--ink-secondary)',
                    }}
                  >
                    {analysis.images.length > 0
                      ? t('compress.imagesFound', { count: analysis.images.length })
                      : t('compress.noImagesBadge')}
                  </span>
                </div>
                {analysis.structuralSavedBytes >= 4096 && (
                  <div className="mt-1.5">
                    <span
                      className="font-mono-tabular inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        color: 'var(--success)',
                        backgroundColor: 'var(--success-soft)',
                        borderColor: 'var(--success-border)',
                      }}
                    >
                      {t('compress.structuralSaved', {
                        saved: formatBytes(analysis.structuralSavedBytes, locale),
                      })}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={handleReplace}
              disabled={compressStatus === 'compressing'}
              className="interactive-btn btn-secondary ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('compress.replace')}
            </button>
          </div>

          {/* 12-Column Asymmetric Bento: Controls (5) + Live Preview Stage (7) */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left Column: Compression Control Studio */}
            <div className="surface-elevated flex flex-col justify-between gap-5 rounded-3xl p-5 sm:p-6 lg:col-span-5">
              <div className="space-y-5">
                {/* Target Size Hero + Input */}
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="compress-target-slider"
                      className="text-xs font-medium tracking-wide text-[var(--ink-secondary)] uppercase"
                    >
                      {t('compress.targetSizeLabel')}
                    </label>
                    <span
                      className="font-mono-tabular rounded-full border px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        color: 'var(--success)',
                        backgroundColor: 'var(--success-soft)',
                        borderColor: 'var(--success-border)',
                      }}
                    >
                      {formatReductionPercent(analysis.originalSize, targetBytes)}
                    </span>
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-3">
                    <span className="font-display text-2xl font-semibold text-[var(--ink-primary)] sm:text-3xl">
                      {formatBytes(targetBytes, locale)}
                    </span>

                    <div className="surface-recessed flex items-center gap-1.5 rounded-xl px-2.5 py-1.5">
                      <input
                        type="number"
                        inputMode="decimal"
                        step={useMbUnit ? '0.1' : '10'}
                        min={useMbUnit ? (activeBounds.minBytes / unitDivisor).toFixed(2) : Math.ceil(activeBounds.minBytes / unitDivisor)}
                        max={useMbUnit ? (activeBounds.maxBytes / unitDivisor).toFixed(2) : Math.ceil(activeBounds.maxBytes / unitDivisor)}
                        value={targetInputText}
                        onChange={(e) => setTargetInputText(e.target.value)}
                        onBlur={handleTargetInputCommit}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            handleTargetInputCommit();
                            e.currentTarget.blur();
                          }
                        }}
                        disabled={!activeBounds.canCompress || compressStatus === 'compressing'}
                        aria-label={t('compress.targetInputAria', { unit: unitLabel })}
                        className="font-mono-tabular w-[4.5rem] bg-transparent text-right text-sm font-medium text-[var(--ink-primary)] focus:outline-none disabled:opacity-50"
                      />
                      <span className="font-mono-tabular text-xs text-[var(--ink-muted)]">
                        {unitLabel}
                      </span>
                    </div>
                  </div>

                  {/* Range Slider */}
                  <div className="mt-4">
                    <input
                      id="compress-target-slider"
                      type="range"
                      min={activeBounds.minBytes}
                      max={Math.max(activeBounds.minBytes + 1, activeBounds.maxBytes)}
                      step={Math.max(1024, Math.round((activeBounds.maxBytes - activeBounds.minBytes) / 200))}
                      value={targetBytes}
                      onChange={(e) => handleSliderChange(Number(e.target.value))}
                      disabled={!activeBounds.canCompress || compressStatus === 'compressing'}
                      aria-label={t('compress.sliderAria')}
                      className="copper-range w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                      style={{
                        background: `linear-gradient(90deg, var(--accent-primary) 0%, var(--accent-primary) ${sliderProgressPercent}%, var(--surface-recessed) ${sliderProgressPercent}%)`,
                      }}
                    />
                    <div className="font-mono-tabular mt-1.5 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                      <span>{formatBytes(activeBounds.minBytes, locale)}</span>
                      <span>{formatBytes(activeBounds.maxBytes, locale)}</span>
                    </div>
                  </div>

                  {/* Quick Preset Chips */}
                  {presetChips.length > 0 && (
                    <div className="mt-3.5 flex flex-wrap gap-1.5">
                      {presetChips.map((chip) => {
                        const isSelected =
                          Math.abs(targetBytes - chip.bytes) <=
                          Math.max(2048, (activeBounds.maxBytes - activeBounds.minBytes) * 0.03);
                        return (
                          <button
                            key={chip.key}
                            type="button"
                            onClick={() => handleSliderChange(chip.bytes)}
                            disabled={compressStatus === 'compressing'}
                            className={`interactive-btn font-mono-tabular rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                              isSelected
                                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                                : 'border-[var(--border-subtle)] bg-[rgba(243,239,230,0.03)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]'
                            }`}
                          >
                            {chip.label}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {!activeBounds.canCompress && (
                    <p
                      className="mt-3 rounded-xl border px-3 py-2 text-xs text-[var(--ink-secondary)]"
                      style={{
                        backgroundColor: 'var(--doc-soft)',
                        borderColor: 'var(--doc-border)',
                      }}
                    >
                      {t('compress.alreadyOptimal')}
                    </p>
                  )}
                </div>

                {/* Strategy Selector */}
                {analysis.images.length > 0 ? (
                  <div>
                    <p className="mb-2 text-xs font-medium tracking-wide text-[var(--ink-secondary)] uppercase">
                      {t('compress.strategyLabel')}
                    </p>
                    <div className="surface-recessed grid grid-cols-2 gap-1 rounded-2xl p-1">
                      <button
                        type="button"
                        onClick={() => void handleStrategyChange('images')}
                        aria-pressed={strategy === 'images'}
                        disabled={calibratingRaster || compressStatus === 'compressing'}
                        className={`interactive-btn flex flex-col items-start rounded-xl px-3 py-2 text-left ${
                          strategy === 'images'
                            ? 'border border-[var(--border-strong)] bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-sm'
                            : 'border border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                          <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[var(--img-accent)]" />
                          {t('compress.strategyImages')}
                        </span>
                        <span className="mt-0.5 text-[11px] leading-snug text-[var(--ink-muted)]">
                          {t('compress.strategyImagesHint')}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleStrategyChange('rasterize')}
                        aria-pressed={strategy === 'rasterize'}
                        disabled={calibratingRaster || compressStatus === 'compressing'}
                        className={`interactive-btn flex flex-col items-start rounded-xl px-3 py-2 text-left ${
                          strategy === 'rasterize'
                            ? 'border border-[var(--border-strong)] bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-sm'
                            : 'border border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                          {calibratingRaster ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" />
                          ) : (
                            <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--doc-accent)]" />
                          )}
                          {t('compress.strategyRasterize')}
                        </span>
                        <span className="mt-0.5 text-[11px] leading-snug text-[var(--ink-muted)]">
                          {calibratingRaster
                            ? t('compress.calibratingRaster')
                            : t('compress.strategyRasterizeHint')}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    className="rounded-2xl border p-3 text-xs leading-relaxed text-[var(--ink-secondary)]"
                    style={{
                      backgroundColor: 'var(--doc-soft)',
                      borderColor: 'var(--doc-border)',
                    }}
                  >
                    {t('compress.noImagesNotice')}
                  </div>
                )}

                {/* Auto-calculated Parameters Telemetry */}
                <div className="surface-recessed rounded-2xl p-3.5">
                  <p className="mb-2.5 text-[11px] font-medium tracking-wide text-[var(--ink-muted)] uppercase">
                    {t('compress.autoParamsTitle')}
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="flex flex-col justify-between">
                      <p className="text-[11px] leading-tight text-[var(--ink-secondary)]">
                        {t('compress.paramCodec')}
                      </p>
                      <p className="font-mono-tabular mt-1 text-xs font-semibold leading-5 text-[var(--ink-primary)] sm:text-sm">
                        {codecDisplayLabel}
                      </p>
                    </div>
                    <div className="flex flex-col justify-between">
                      <p className="text-[11px] leading-tight text-[var(--ink-secondary)]">
                        {t('compress.paramScale')}
                      </p>
                      <p className="font-mono-tabular mt-1 text-sm font-semibold text-[var(--ink-primary)]">
                        {effectiveScalePercent}%
                      </p>
                    </div>
                    <div className="flex flex-col justify-between">
                      <p className="text-[11px] leading-tight text-[var(--ink-secondary)]">
                        {t('compress.paramText')}
                      </p>
                      <p
                        className="mt-1 text-xs font-semibold leading-5"
                        style={{
                          color:
                            strategy === 'images' ? 'var(--success)' : 'var(--doc-accent)',
                        }}
                      >
                        {strategy === 'images'
                          ? t('compress.paramTextKept')
                          : t('compress.paramTextRaster')}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Output Folder Picker (Tauri only) */}
                {isTauriRuntime() && (
                  <div className="surface-recessed flex items-center justify-between gap-2 rounded-2xl px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[11px] font-medium tracking-wide text-[var(--ink-muted)] uppercase">
                        {t('compress.outputFolderLabel')}
                      </p>
                      <p
                        className="mt-0.5 truncate text-xs text-[var(--ink-primary)]"
                        title={settings.outputDir ?? t('compress.defaultDownloadsDir')}
                      >
                        {settings.outputDir ?? t('compress.defaultDownloadsDir')}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {settings.outputDir && (
                        <button
                          type="button"
                          onClick={() => onUpdateSettings((prev) => ({ ...prev, outputDir: null }))}
                          aria-label={t('compress.resetFolderAria')}
                          className="interactive-btn btn-secondary rounded-lg p-1.5"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleChooseDir}
                        className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        {t('compress.folderButton')}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Action, Progress, Error & Result */}
              <div className="space-y-3">
                {compressStatus === 'error' && compressError && (
                  <div
                    className="flex items-start gap-2.5 rounded-2xl border p-3.5 text-xs sm:text-sm"
                    style={{
                      backgroundColor: 'var(--error-soft)',
                      borderColor: 'var(--error-border)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--error)]" />
                    <span>{compressError}</span>
                  </div>
                )}

                {compressStatus === 'done' && outputRecord && compressResult && (
                  <div
                    className="rounded-2xl border p-4"
                    style={{
                      backgroundColor: 'var(--success-soft)',
                      borderColor: 'var(--success-border)',
                    }}
                  >
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--success)]" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-[var(--ink-primary)]" title={outputRecord.outputName}>
                          {t('compress.doneTitle', { name: outputRecord.outputName })}
                        </p>
                        <div className="font-mono-tabular mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--ink-secondary)]">
                          <span>
                            {formatBytes(compressResult.originalSize, locale)} →{' '}
                            <strong className="text-[var(--ink-primary)]">
                              {formatBytes(compressResult.compressedSize, locale)}
                            </strong>
                          </span>
                          <span className="text-[var(--success)]">
                            ({formatReductionPercent(compressResult.originalSize, compressResult.compressedSize)})
                          </span>
                          <span className="text-[var(--ink-muted)]">
                            • {t('compress.donePasses', { passes: compressResult.passes })}
                          </span>
                        </div>

                        {compressResult.compressedSize >= compressResult.originalSize && (
                          <p className="mt-1.5 text-xs text-[var(--ink-secondary)]">
                            {t('compress.doneNoSavings')}
                          </p>
                        )}
                        {!compressResult.hitTarget &&
                          compressResult.compressedSize < compressResult.originalSize && (
                            <p className="mt-1.5 text-xs text-[var(--ink-secondary)]">
                              {t('compress.doneTargetMissed')}
                            </p>
                          )}

                        <div className="mt-3 flex flex-wrap gap-2">
                          {!isTauriRuntime() && (
                            <button
                              type="button"
                              onClick={() => downloadConvertedFile(outputRecord)}
                              className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                            >
                              <Download className="h-3.5 w-3.5 text-[var(--success)]" />
                              {t('compress.download')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={handleOpenOutput}
                            className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                          >
                            <ExternalLink className="h-3.5 w-3.5 text-[var(--success)]" />
                            {t('compress.openFile')}
                          </button>
                          {canShareFile(outputRecord) && (
                            <button
                              type="button"
                              onClick={handleShareOutput}
                              className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                            >
                              <Share2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                              {t('compress.share')}
                            </button>
                          )}
                          {isTauriRuntime() && (
                            <button
                              type="button"
                              onClick={handleRevealOutput}
                              className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                            >
                              <FolderOpen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                              {t('compress.showInFolder')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={handleReset}
                            className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                          >
                            {t('compress.anotherFile')}
                          </button>
                        </div>

                        {actionError && (
                          <p className="mt-2 text-xs text-[var(--error)]">{actionError}</p>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleCompress}
                  disabled={compressStatus === 'compressing' || calibratingRaster}
                  className="interactive-btn btn-copper flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3.5 text-sm font-semibold sm:text-base"
                >
                  {compressStatus === 'compressing' ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Minimize2 className="h-4 w-4" />
                  )}
                  {compressStatus === 'compressing'
                    ? progressText
                    : t('compress.compressAction', { size: formatBytes(targetBytes, locale) })}
                </button>

                {compressStatus === 'compressing' && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-recessed)]">
                    <div
                      className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                      style={{ width: `${progressRatio}%` }}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Live Image Quality Preview Stage */}
            <div className="surface-elevated flex flex-col rounded-3xl p-5 sm:p-6 lg:col-span-7 lg:self-start">
              {/* Preview Top Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)] sm:text-base">
                    {t('compress.previewTitle')}
                  </h2>
                  {previewUpdating && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-primary)]">
                      <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-primary)]" />
                      {t('compress.previewUpdating')}
                    </span>
                  )}
                </div>

                {/* Image / Page Switcher */}
                <div className="flex items-center gap-1.5">
                  <span className="font-mono-tabular rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-2.5 py-1 text-[11px] text-[var(--ink-secondary)]">
                    {strategy === 'images' && analysis.images.length > 0
                      ? t('compress.previewImageLabel', {
                          index: Math.min(selectedImageIdx, analysis.images.length - 1) + 1,
                          total: analysis.images.length,
                        })
                      : t('compress.previewPageLabel')}
                  </span>

                  {showImageSwitcher && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedImageIdx((prev) =>
                            prev <= 0 ? analysis.images.length - 1 : prev - 1,
                          )
                        }
                        aria-label={t('compress.prevImageAria')}
                        className="interactive-btn btn-secondary flex h-7 w-7 items-center justify-center rounded-lg"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedImageIdx((prev) =>
                            prev >= analysis.images.length - 1 ? 0 : prev + 1,
                          )
                        }
                        aria-label={t('compress.nextImageAria')}
                        className="interactive-btn btn-secondary flex h-7 w-7 items-center justify-center rounded-lg"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* View Mode + Zoom Bar */}
              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
                <div className="surface-recessed inline-flex items-center gap-0.5 rounded-xl p-1">
                  {(
                    [
                      { id: 'split', label: t('compress.viewSplit') },
                      { id: 'compressed', label: t('compress.viewCompressed') },
                      { id: 'original', label: t('compress.viewOriginal') },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={previewView === item.id}
                      onClick={() => {
                        setPreviewView(item.id);
                        if (item.id === 'split') setZoomActual(false);
                      }}
                      className={`interactive-btn rounded-lg px-2.5 py-1 text-xs font-medium ${
                        previewView === item.id
                          ? 'border border-[var(--border-strong)] bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-sm'
                          : 'border border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div className="surface-recessed inline-flex items-center gap-0.5 rounded-xl p-1">
                  <button
                    type="button"
                    aria-pressed={!zoomActual}
                    onClick={() => setZoomActual(false)}
                    className={`interactive-btn rounded-lg px-2.5 py-1 text-xs font-medium ${
                      !zoomActual
                        ? 'border border-[var(--border-strong)] bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-sm'
                        : 'border border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {t('compress.zoomFit')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={zoomActual}
                    onClick={() => {
                      setZoomActual(true);
                      if (previewView === 'split') setPreviewView('compressed');
                    }}
                    className={`interactive-btn font-mono-tabular rounded-lg px-2.5 py-1 text-xs font-medium ${
                      zoomActual
                        ? 'border border-[var(--border-strong)] bg-[var(--surface-floating)] text-[var(--ink-primary)] shadow-sm'
                        : 'border border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    {t('compress.zoomActual')}
                  </button>
                </div>
              </div>

              {/* Recessed Preview Stage */}
              <div
                onPointerDown={handleSplitPointerDown}
                onPointerMove={handleSplitPointerMove}
                onPointerUp={handleSplitPointerUp}
                onPointerCancel={handleSplitPointerUp}
                className={`surface-recessed relative mt-3.5 flex min-h-[280px] flex-1 items-center justify-center rounded-2xl sm:min-h-[360px] ${
                  zoomActual
                    ? 'max-h-[460px] overflow-auto p-3'
                    : previewView === 'split'
                      ? 'cursor-ew-resize select-none overflow-hidden p-3 touch-none'
                      : 'overflow-hidden p-3'
                }`}
              >
                {!originalPreviewUrl && !compressedPreviewUrl ? (
                  <div className="flex flex-col items-center gap-2 text-center text-xs text-[var(--ink-muted)]">
                    <ImageIcon className="h-7 w-7 opacity-40" />
                    <span>{t('compress.previewUnavailable')}</span>
                  </div>
                ) : previewView === 'split' && originalPreviewUrl && compressedPreviewUrl && !zoomActual ? (
                  <div className="relative flex h-full w-full items-center justify-center">
                    <div
                      ref={splitFrameRef}
                      className="relative inline-block max-h-[420px] max-w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#FFFFFF]"
                    >
                      {/* Original Base Layer keeps the frame at full display size for any aspect ratio */}
                      <img
                        src={originalPreviewUrl}
                        alt={t('compress.labelOriginal')}
                        draggable={false}
                        className="block max-h-[420px] w-auto max-w-full object-contain"
                      />
                      {/* Compressed Overlay Layer clipped to the right side of the split curtain */}
                      <img
                        src={compressedPreviewUrl}
                        alt={t('compress.labelCompressed')}
                        draggable={false}
                        className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                        style={{
                          clipPath: `inset(0 0 0 ${splitPos}%)`,
                        }}
                      />

                      {/* Divider Curtain */}
                      <div
                        className="pointer-events-none absolute inset-y-0 w-0.5 bg-[var(--accent-primary)] shadow-[0_0_12px_rgba(224,109,59,0.7)]"
                        style={{ left: `${splitPos}%` }}
                      >
                        <div
                          role="slider"
                          tabIndex={0}
                          aria-label={t('compress.splitSliderAria')}
                          aria-valuemin={2}
                          aria-valuemax={98}
                          aria-valuenow={Math.round(splitPos)}
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft') {
                              e.preventDefault();
                              setSplitPos((p) => Math.max(2, p - 4));
                            } else if (e.key === 'ArrowRight') {
                              e.preventDefault();
                              setSplitPos((p) => Math.min(98, p + 4));
                            }
                          }}
                          className="pointer-events-auto absolute top-1/2 left-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-[var(--ink-primary)] bg-[var(--accent-primary)] text-[#fffaf4] shadow-[0_4px_14px_rgba(0,0,0,0.45)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] focus-visible:outline-offset-2"
                        >
                          <MoveHorizontal className="h-3.5 w-3.5" />
                        </div>
                      </div>

                      {/* Corner Labels */}
                      <span className="pointer-events-none absolute top-2.5 left-2.5 rounded-md border border-[var(--border-strong)] bg-[rgba(14,14,13,0.78)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-primary)] backdrop-blur-sm">
                        {t('compress.labelOriginal')}
                      </span>
                      <span className="pointer-events-none absolute top-2.5 right-2.5 rounded-md border border-[var(--accent-border)] bg-[rgba(14,14,13,0.78)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-primary)] backdrop-blur-sm">
                        {t('compress.labelCompressed')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div
                    className={
                      zoomActual
                        ? 'inline-block'
                        : 'relative inline-block max-h-[420px] max-w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#FFFFFF]'
                    }
                  >
                    {!zoomActual && originalPreviewUrl && (
                      <img
                        src={originalPreviewUrl}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                        className="invisible block max-h-[420px] w-auto max-w-full object-contain"
                      />
                    )}
                    <img
                      src={previewView === 'original' ? (originalPreviewUrl ?? compressedPreviewUrl ?? '') : (compressedPreviewUrl ?? originalPreviewUrl ?? '')}
                      alt={
                        previewView === 'original'
                          ? t('compress.labelOriginal')
                          : t('compress.labelCompressed')
                      }
                      draggable={false}
                      className={
                        zoomActual
                          ? 'block max-w-none rounded-xl border border-[var(--border-subtle)] bg-[#FFFFFF]'
                          : 'absolute inset-0 block h-full w-full object-contain'
                      }
                    />
                  </div>
                )}
              </div>

              {/* Telemetry Footer */}
              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] pt-3">
                <div className="font-mono-tabular flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-secondary)]">
                  {previewStats && (
                    <>
                      <span>
                        <span className="text-[var(--ink-muted)]">{t('compress.previewDimensions')} </span>
                        {previewStats.originalWidth}×{previewStats.originalHeight} →{' '}
                        <span className="text-[var(--ink-primary)]">
                          {previewStats.outputWidth}×{previewStats.outputHeight}
                        </span>
                      </span>
                      <span>
                        <span className="text-[var(--ink-muted)]">{t('compress.previewWeight')} </span>
                        {formatBytes(previewStats.originalBytes, locale)} →{' '}
                        <span className="text-[var(--ink-primary)]">
                          {formatBytes(previewStats.compressedBytes, locale)}
                        </span>{' '}
                        <span className="text-[var(--success)]">
                          ({formatReductionPercent(previewStats.originalBytes, previewStats.compressedBytes)})
                        </span>
                      </span>
                    </>
                  )}
                </div>

                <span
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
                  style={{
                    color: qualityMeta.color,
                    backgroundColor: qualityMeta.bg,
                    borderColor: qualityMeta.border,
                  }}
                >
                  <span className="text-[var(--ink-secondary)]">{t('compress.qualityLabel')}</span>
                  <span>{qualityMeta.label}</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
