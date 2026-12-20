import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  FolderOpen,
  History,
  Layers,
  Loader2,
  Play,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import {
  ALL_FORMATS,
  FormatId,
  formatBytes,
  getDefaultTargetForSource,
  isImageFormat,
  normalizeExtension,
  OUTPUT_FORMATS,
} from '../core/formats';
import {
  canShareFile,
  ConversionJobSettings,
  ConvertOutputRecord,
  convertSingleItem,
  downloadConvertedFile,
  isTauriRuntime,
  mergeImagesToSinglePdf,
  openConvertedFile,
  pickOutputDirectory,
  revealConvertedFile,
  SelectedFileItem,
  shareConvertedFile,
} from '../core/platformBridge';
import { useI18n } from '../i18n';
import { DropZone } from './DropZone';
import { FormatBadge } from './FormatBadge';
import { FormatCombobox } from './FormatCombobox';

export interface QueueEntry {
  item: SelectedFileItem;
  targetFormat: FormatId;
  status: 'pending' | 'converting' | 'done' | 'error';
  outputs: ConvertOutputRecord[];
  error?: string;
}

export interface HistoryEntry {
  id: string;
  sourceName: string;
  targetFormat: FormatId;
  outputs: ConvertOutputRecord[];
  timestamp: string;
}

interface DetailedModeProps {
  settings: ConversionJobSettings;
  onUpdateSettings: React.Dispatch<React.SetStateAction<ConversionJobSettings>>;
  isExternalDragHover: boolean;
  externalDroppedBatch: SelectedFileItem[];
  onConsumeDroppedBatch: () => void;
  history: HistoryEntry[];
  onRecordHistory: (sourceName: string, targetExt: FormatId, outputs: ConvertOutputRecord[]) => void;
}

export const DetailedMode: React.FC<DetailedModeProps> = ({
  settings,
  onUpdateSettings,
  isExternalDragHover,
  externalDroppedBatch,
  onConsumeDroppedBatch,
  history,
  onRecordHistory,
}) => {
  const { locale, t } = useI18n();
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [globalFormat, setGlobalFormat] = useState<FormatId | ''>('');
  const [mergeImagesToPdf, setMergeImagesToPdf] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [actionError, setActionError] = useState('');

  const handleOpenOutput = async (record: ConvertOutputRecord) => {
    setActionError('');
    try {
      await openConvertedFile(record);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevealOutput = async (record: ConvertOutputRecord) => {
    setActionError('');
    try {
      await revealConvertedFile(record);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleShareOutput = async (record: ConvertOutputRecord) => {
    setActionError('');
    try {
      await shareConvertedFile(record);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const appendFiles = React.useCallback((items: SelectedFileItem[]) => {
    setQueue((prev) => [
      ...prev,
      ...items.map((item) => ({
        item,
        targetFormat: getDefaultTargetForSource(item.ext),
        status: 'pending' as const,
        outputs: [],
      })),
    ]);
  }, []);

  React.useEffect(() => {
    if (externalDroppedBatch.length > 0) {
      appendFiles(externalDroppedBatch);
      onConsumeDroppedBatch();
    }
  }, [externalDroppedBatch, appendFiles, onConsumeDroppedBatch]);

  const pdfImageMergeCount = useMemo(
    () =>
      queue.filter((entry) => {
        const src = normalizeExtension(entry.item.ext);
        return isImageFormat(src) && entry.targetFormat === 'pdf';
      }).length,
    [queue],
  );

  const handleGlobalFormatChange = (fmt: FormatId) => {
    setGlobalFormat(fmt);
    setQueue((prev) =>
      prev.map((entry) => {
        const compatible = ALL_FORMATS.some((f) => f.id === fmt);
        if (!compatible) return entry;
        return {
          ...entry,
          targetFormat: fmt,
          status: entry.status === 'done' || entry.status === 'error' ? 'pending' : entry.status,
          error: undefined,
        };
      }),
    );
  };

  const handleChooseDir = async () => {
    const dir = await pickOutputDirectory();
    if (dir) {
      onUpdateSettings((prev) => ({ ...prev, outputDir: dir }));
    }
  };

  const handleConvertAll = async () => {
    if (queue.length === 0 || isRunning) return;
    setIsRunning(true);

    const shouldMerge = mergeImagesToPdf && pdfImageMergeCount >= 2;
    const mergeIndices: number[] = [];
    const singleIndices: number[] = [];

    queue.forEach((entry, index) => {
      const src = normalizeExtension(entry.item.ext);
      if (shouldMerge && isImageFormat(src) && entry.targetFormat === 'pdf') {
        mergeIndices.push(index);
      } else {
        singleIndices.push(index);
      }
    });

    const totalSteps = singleIndices.length + (mergeIndices.length > 0 ? 1 : 0);
    setProgress({ done: 0, total: totalSteps });
    let completed = 0;

    if (mergeIndices.length > 0) {
      setQueue((prev) =>
        prev.map((e, idx) =>
          mergeIndices.includes(idx) ? { ...e, status: 'converting', error: undefined } : e,
        ),
      );
      try {
        const mergeItems = mergeIndices.map((idx) => queue[idx].item);
        const mergedOut = await mergeImagesToSinglePdf(mergeItems, settings);
        setQueue((prev) =>
          prev.map((e, idx) =>
            mergeIndices.includes(idx)
              ? { ...e, status: 'done', outputs: [mergedOut] }
              : e,
          ),
        );
        onRecordHistory(
          t('detailed.mergedHistoryName', { count: mergeItems.length }),
          'pdf',
          [mergedOut],
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setQueue((prev) =>
          prev.map((e, idx) =>
            mergeIndices.includes(idx) ? { ...e, status: 'error', error: msg } : e,
          ),
        );
      }
      completed += 1;
      setProgress({ done: completed, total: totalSteps });
    }

    for (const idx of singleIndices) {
      const current = queue[idx];
      setQueue((prev) =>
        prev.map((e, i) => (i === idx ? { ...e, status: 'converting', error: undefined } : e)),
      );
      try {
        const outs = await convertSingleItem(current.item, current.targetFormat, settings);
        setQueue((prev) =>
          prev.map((e, i) => (i === idx ? { ...e, status: 'done', outputs: outs } : e)),
        );
        onRecordHistory(current.item.name, current.targetFormat, outs);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setQueue((prev) =>
          prev.map((e, i) => (i === idx ? { ...e, status: 'error', error: msg } : e)),
        );
      }
      completed += 1;
      setProgress({ done: completed, total: totalSteps });
    }

    setIsRunning(false);
  };

  return (
    <section className="mx-auto w-full max-w-6xl px-4 py-4 sm:px-6">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-semibold text-[var(--ink-primary)] sm:text-2xl">
            {t('detailed.title')}
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            {t('detailed.subtitle')}
          </p>
        </div>
      </div>

      {actionError && (
        <div
          className="mb-4 flex items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 text-xs text-[var(--ink-primary)]"
          style={{
            backgroundColor: 'var(--error-soft)',
            borderColor: 'var(--error-border)',
          }}
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-[var(--error)]" />
            {actionError}
          </span>
          <button
            type="button"
            onClick={() => setActionError('')}
            className="interactive-btn rounded-lg p-1 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            aria-label={t('detailed.dismissErrorAria')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* Left Column: DropZone + Queue */}
        <div className="space-y-4">
          <div className="surface-elevated rounded-3xl p-4">
            <DropZone
              multiple
              compact
              isExternalDragHover={isExternalDragHover}
              onFilesAdded={appendFiles}
            />
          </div>

          {queue.length > 0 && (
            <div className="surface-elevated rounded-3xl p-4 sm:p-5">
              {/* Batch Action Bar */}
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
                <div className="flex items-center gap-2">
                  <span className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                    {t('detailed.queueTitle')}
                  </span>
                  <span className="font-mono-tabular rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-2 py-0.5 text-xs text-[var(--ink-secondary)]">
                    {queue.length}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-56">
                    <FormatCombobox
                      candidates={OUTPUT_FORMATS}
                      value={globalFormat}
                      onChange={handleGlobalFormatChange}
                      placeholder={t('detailed.globalFormatPlaceholder')}
                      compact
                      ariaLabel={t('detailed.globalFormatAria')}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => setQueue([])}
                    className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t('detailed.clear')}
                  </button>
                </div>
              </div>

              {/* Queue Items */}
              <div className="space-y-2.5">
                {queue.map((entry, idx) => (
                  <div
                    key={entry.item.id}
                    className="surface-recessed flex flex-col gap-3 rounded-2xl p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <FormatBadge ext={entry.item.ext} size="md" />
                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate text-sm font-medium text-[var(--ink-primary)]"
                          title={entry.item.name}
                        >
                          {entry.item.name}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)]">
                          <span className="font-mono-tabular">
                            {formatBytes(entry.item.size, locale)}
                          </span>
                          {entry.status === 'done' && entry.outputs[0] && (
                            <span className="inline-flex items-center gap-1 text-[var(--success)]">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span className="font-mono-tabular">
                                {formatBytes(
                                  entry.outputs.reduce((s, o) => s + o.outputSize, 0),
                                  locale,
                                )}
                              </span>
                            </span>
                          )}
                          {entry.status === 'converting' && (
                            <span className="inline-flex items-center gap-1 text-[var(--accent-primary)]">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              {t('detailed.statusConverting')}
                            </span>
                          )}
                          {entry.status === 'error' && (
                            <span
                              className="inline-flex items-center gap-1 text-[var(--error)]"
                              title={entry.error}
                            >
                              <AlertCircle className="h-3.5 w-3.5" />
                              {entry.error || t('detailed.statusError')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="w-40 shrink-0">
                        <FormatCombobox
                          sourceExt={entry.item.ext}
                          value={entry.targetFormat}
                          onChange={(nextFmt) => {
                            setQueue((prev) =>
                              prev.map((q, i) =>
                                i === idx
                                  ? { ...q, targetFormat: nextFmt, status: 'pending', error: undefined }
                                  : q,
                              ),
                            );
                          }}
                          compact
                          ariaLabel={t('detailed.itemTargetAria', { name: entry.item.name })}
                        />
                      </div>

                      {entry.status === 'done' && entry.outputs[0] && (
                        <>
                          {!isTauriRuntime() && (
                            <button
                              type="button"
                              title={t('detailed.downloadResult')}
                              onClick={() => downloadConvertedFile(entry.outputs[0])}
                              className="interactive-btn btn-secondary rounded-xl p-2 text-[var(--success)]"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            title={t('detailed.openResult')}
                            onClick={() => handleOpenOutput(entry.outputs[0])}
                            className="interactive-btn btn-secondary rounded-xl p-2 text-[var(--success)]"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </button>
                          {canShareFile(entry.outputs[0]) && (
                            <button
                              type="button"
                              title={t('detailed.share')}
                              onClick={() => handleShareOutput(entry.outputs[0])}
                              className="interactive-btn btn-secondary rounded-xl p-2 text-[var(--accent-primary)]"
                            >
                              <Share2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {isTauriRuntime() && (
                            <button
                              type="button"
                              title={t('detailed.showInFolder')}
                              onClick={() => handleRevealOutput(entry.outputs[0])}
                              className="interactive-btn btn-secondary rounded-xl p-2 text-[var(--accent-primary)]"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </>
                      )}

                      <button
                        type="button"
                        disabled={isRunning}
                        title={t('detailed.removeFromQueue')}
                        onClick={() =>
                          setQueue((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="interactive-btn btn-secondary rounded-xl p-2 text-[var(--ink-muted)] hover:text-[var(--error)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {queue.length === 0 && (
            <div className="surface-elevated rounded-3xl p-8 text-center">
              <p className="text-sm text-[var(--ink-secondary)]">
                {t('detailed.emptyQueue')}
              </p>
            </div>
          )}
        </div>

        {/* Right Sidebar: Settings + Run + History */}
        <aside className="space-y-3.5">
          <div className="surface-elevated space-y-4 rounded-3xl p-4 sm:p-5">
            {/* Output Directory */}
            <div>
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                {t('detailed.outputTitle')}
              </h2>

              {isTauriRuntime() ? (
                <div className="mt-2.5 space-y-2.5">
                  <div className="surface-recessed grid grid-cols-2 gap-1 rounded-xl p-1">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSettings((prev) => ({ ...prev, outputDir: null }))
                      }
                      className={`interactive-btn rounded-lg px-2 py-1.5 text-xs font-medium ${
                        settings.outputDir === null
                          ? 'bg-[var(--surface-floating)] text-[var(--ink-primary)] border border-[var(--border-strong)]'
                          : 'text-[var(--ink-secondary)] border border-transparent'
                      }`}
                    >
                      {t('detailed.nextToFile')}
                    </button>
                    <button
                      type="button"
                      onClick={handleChooseDir}
                      className={`interactive-btn rounded-lg px-2 py-1.5 text-xs font-medium ${
                        settings.outputDir !== null
                          ? 'bg-[var(--surface-floating)] text-[var(--ink-primary)] border border-[var(--border-strong)]'
                          : 'text-[var(--ink-secondary)] border border-transparent'
                      }`}
                    >
                      {t('detailed.chooseFolder')}
                    </button>
                  </div>

                  {settings.outputDir && (
                    <div className="surface-recessed flex items-center justify-between gap-2 rounded-xl px-3 py-2">
                      <span
                        className="truncate text-xs text-[var(--ink-secondary)]"
                        title={settings.outputDir}
                      >
                        {settings.outputDir}
                      </span>
                      <button
                        type="button"
                        onClick={handleChooseDir}
                        className="interactive-btn shrink-0 text-xs font-medium text-[var(--accent-primary)] hover:underline"
                      >
                        {t('detailed.change')}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-xs text-[var(--ink-muted)]">
                  {t('detailed.webOutputHint')}
                </p>
              )}

              <label className="mt-3 flex cursor-pointer items-center gap-2.5 text-xs text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={!settings.overwrite}
                  onChange={(e) =>
                    onUpdateSettings((prev) => ({ ...prev, overwrite: !e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-[var(--border-strong)] accent-[var(--accent-primary)]"
                />
                {t('detailed.noOverwrite')}
              </label>
            </div>

            <hr className="border-[var(--border-subtle)]" />

            {/* Image Options */}
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                {t('detailed.imagesTitle')}
              </h2>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="text-[var(--ink-secondary)]">{t('detailed.jpgWebpQuality')}</span>
                  <span className="font-mono-tabular text-[var(--ink-primary)]">
                    {settings.image.quality}%
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={settings.image.quality}
                  onChange={(e) =>
                    onUpdateSettings((prev) => ({
                      ...prev,
                      image: { ...prev.image, quality: Number(e.target.value) },
                    }))
                  }
                  className="copper-range w-full"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs text-[var(--ink-secondary)]">
                    {t('detailed.maxWidth')}
                  </label>
                  <select
                    value={settings.image.maxWidth ?? ''}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        image: {
                          ...prev.image,
                          maxWidth: e.target.value ? Number(e.target.value) : null,
                        },
                      }))
                    }
                    className="surface-recessed w-full rounded-xl px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                  >
                    <option value="">{t('detailed.original')}</option>
                    <option value="1920">1920 px</option>
                    <option value="1280">1280 px</option>
                    <option value="800">800 px</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-[var(--ink-secondary)]">
                    {t('detailed.svgScale')}
                  </label>
                  <select
                    value={settings.image.svgScale}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        image: { ...prev.image, svgScale: Number(e.target.value) },
                      }))
                    }
                    className="surface-recessed w-full rounded-xl px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                  >
                    <option value="1">{t('detailed.svgScale1')}</option>
                    <option value="2">{t('detailed.svgScale2')}</option>
                    <option value="3">{t('detailed.svgScale3')}</option>
                  </select>
                </div>
              </div>
            </div>

            <hr className="border-[var(--border-subtle)]" />

            {/* PDF Options */}
            <div className="space-y-3">
              <h2 className="font-display text-sm font-semibold text-[var(--ink-primary)]">
                {t('detailed.pdfTitle')}
              </h2>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs text-[var(--ink-secondary)]">
                    {t('detailed.pageSize')}
                  </label>
                  <select
                    value={settings.pdf.pageSize}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        pdf: {
                          ...prev.pdf,
                          pageSize: e.target.value as 'A4' | 'LETTER' | 'fit',
                        },
                      }))
                    }
                    className="surface-recessed w-full rounded-xl px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                  >
                    <option value="A4">A4</option>
                    <option value="LETTER">Letter</option>
                    <option value="fit">{t('detailed.pageSizeFit')}</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-[var(--ink-secondary)]">
                    {t('detailed.orientation')}
                  </label>
                  <select
                    value={settings.pdf.orientation}
                    onChange={(e) =>
                      onUpdateSettings((prev) => ({
                        ...prev,
                        pdf: {
                          ...prev.pdf,
                          orientation: e.target.value as 'portrait' | 'landscape',
                        },
                      }))
                    }
                    className="surface-recessed w-full rounded-xl px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                  >
                    <option value="portrait">{t('detailed.portrait')}</option>
                    <option value="landscape">{t('detailed.landscape')}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-[var(--ink-secondary)]">
                  {t('detailed.pdfRenderLabel')}
                </label>
                <select
                  value={settings.pdf.imageScale}
                  onChange={(e) =>
                    onUpdateSettings((prev) => ({
                      ...prev,
                      pdf: { ...prev.pdf, imageScale: Number(e.target.value) },
                    }))
                  }
                  className="surface-recessed w-full rounded-xl px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]"
                >
                  <option value="1.5">{t('detailed.pdfRender15')}</option>
                  <option value="2">{t('detailed.pdfRender2')}</option>
                  <option value="3">{t('detailed.pdfRender3')}</option>
                </select>
              </div>

              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-xs transition-colors ${
                  pdfImageMergeCount >= 2
                    ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--ink-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--surface-recessed)] text-[var(--ink-secondary)]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={mergeImagesToPdf}
                  onChange={(e) => setMergeImagesToPdf(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded accent-[var(--accent-primary)]"
                />
                <span className="flex-1">
                  <span className="inline-flex items-center gap-1 font-medium">
                    <Layers className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    {t('detailed.mergeImagesTitle')}
                  </span>
                  <span className="mt-0.5 block text-[11px] text-[var(--ink-muted)]">
                    {pdfImageMergeCount >= 2
                      ? t('detailed.mergeImagesActive', { count: pdfImageMergeCount })
                      : t('detailed.mergeImagesInactive')}
                  </span>
                </span>
              </label>
            </div>

            {/* Run Button */}
            <div>
              <button
                type="button"
                disabled={queue.length === 0 || isRunning}
                onClick={handleConvertAll}
                className="interactive-btn btn-copper flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold"
              >
                <Play className="h-4 w-4" />
                {isRunning
                  ? t('detailed.progressDone', { done: progress.done, total: progress.total })
                  : t('detailed.convertAll', { count: queue.length })}
              </button>

              {isRunning && progress.total > 0 && (
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-recessed)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                    style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Session History */}
          <div className="surface-elevated rounded-3xl p-4">
            <button
              type="button"
              onClick={() => setHistoryOpen((prev) => !prev)}
              className="interactive-btn flex w-full items-center justify-between text-left"
            >
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                <History className="h-4 w-4 text-[var(--accent-primary)]" />
                {t('detailed.historyTitle', { count: history.length })}
              </span>
              <ChevronDown
                className={`h-4 w-4 text-[var(--ink-secondary)] transition-transform duration-200 ${
                  historyOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {historyOpen && (
              <div className="mt-3 max-h-56 space-y-2 overflow-y-auto pr-1">
                {history.length === 0 ? (
                  <p className="text-xs text-[var(--ink-muted)]">
                    {t('detailed.historyEmpty')}
                  </p>
                ) : (
                  history.map((h) => (
                    <div
                      key={h.id}
                      className="surface-recessed flex items-center justify-between gap-2 rounded-xl px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-[var(--ink-primary)]">
                          {h.sourceName} → {h.targetFormat.toUpperCase()}
                        </p>
                        <p className="font-mono-tabular text-[11px] text-[var(--ink-muted)]">
                          {h.timestamp}
                        </p>
                      </div>
                      {h.outputs[0] && (
                        <button
                          type="button"
                          onClick={() => handleOpenOutput(h.outputs[0])}
                          className="interactive-btn btn-secondary shrink-0 rounded-lg p-1.5 text-[var(--success)]"
                          title={t('detailed.open')}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
};
