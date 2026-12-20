import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  Share2,
  Sparkles,
} from 'lucide-react';
import {
  FORMATS,
  FormatId,
  formatBytes,
  getDefaultTargetForSource,
} from '../core/formats';
import {
  canShareFile,
  ConversionJobSettings,
  ConvertOutputRecord,
  convertSingleItem,
  downloadConvertedFile,
  isTauriRuntime,
  openConvertedFile,
  pickFilesDialog,
  revealConvertedFile,
  SelectedFileItem,
  shareConvertedFile,
} from '../core/platformBridge';
import { useI18n } from '../i18n';
import { DropZone } from './DropZone';
import { FormatBadge } from './FormatBadge';
import { FormatCombobox } from './FormatCombobox';

interface SimpleModeProps {
  settings: ConversionJobSettings;
  isExternalDragHover: boolean;
  externalDroppedFile: SelectedFileItem | null;
  onConsumeDroppedFile: () => void;
  onRecordHistory: (sourceName: string, targetExt: FormatId, outputs: ConvertOutputRecord[]) => void;
}

export const SimpleMode: React.FC<SimpleModeProps> = ({
  settings,
  isExternalDragHover,
  externalDroppedFile,
  onConsumeDroppedFile,
  onRecordHistory,
}) => {
  const { locale, t } = useI18n();
  const [file, setFile] = useState<SelectedFileItem | null>(null);
  const [targetFormat, setTargetFormat] = useState<FormatId | ''>('');
  const [status, setStatus] = useState<'idle' | 'converting' | 'done' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [actionError, setActionError] = useState<string>('');
  const [outputs, setOutputs] = useState<ConvertOutputRecord[]>([]);

  React.useEffect(() => {
    if (externalDroppedFile) {
      handleSelectFile(externalDroppedFile);
      onConsumeDroppedFile();
    }
  }, [externalDroppedFile, onConsumeDroppedFile]);

  const handleSelectFile = (item: SelectedFileItem) => {
    setFile(item);
    setTargetFormat(getDefaultTargetForSource(item.ext));
    setStatus('idle');
    setErrorMsg('');
    setOutputs([]);
  };

  const handleReplace = async () => {
    const picked = await pickFilesDialog(false);
    if (picked[0]) {
      handleSelectFile(picked[0]);
    }
  };

  const handleConvert = async () => {
    if (!file || !targetFormat) return;
    setStatus('converting');
    setErrorMsg('');
    setActionError('');
    try {
      const res = await convertSingleItem(file, targetFormat, settings);
      setOutputs(res);
      setStatus('done');
      onRecordHistory(file.name, targetFormat, res);
    } catch (err) {
      setStatus('error');
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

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

  const handleReset = () => {
    setFile(null);
    setTargetFormat('');
    setStatus('idle');
    setErrorMsg('');
    setActionError('');
    setOutputs([]);
  };

  const targetLabel = targetFormat ? FORMATS[targetFormat].label : '...';
  const totalOutSize = outputs.reduce((acc, o) => acc + o.outputSize, 0);

  return (
    <section className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6 sm:py-10">
      <div className="mb-6 text-center">
        <h1 className="font-display text-2xl font-semibold text-[var(--ink-primary)] sm:text-3xl">
          {t('simple.title')}
        </h1>
        <p className="mt-2 text-sm text-[var(--ink-secondary)]">
          {t('simple.subtitle')}
        </p>
      </div>

      {!file ? (
        <div className="surface-elevated rounded-3xl p-4 sm:p-6">
          <DropZone
            multiple={false}
            isExternalDragHover={isExternalDragHover}
            onFilesAdded={(items) => {
              if (items[0]) handleSelectFile(items[0]);
            }}
          />
        </div>
      ) : (
        <div className="surface-elevated rounded-3xl p-5 sm:p-7">
          {/* Loaded File Card */}
          <div className="surface-recessed flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
            <div className="flex min-w-0 items-center gap-3">
              <FormatBadge ext={file.ext} size="lg" />
              <div className="min-w-0">
                <p
                  className="truncate text-sm font-medium text-[var(--ink-primary)] sm:text-base"
                  title={file.name}
                >
                  {file.name}
                </p>
                <p className="font-mono-tabular text-xs text-[var(--ink-secondary)]">
                  {formatBytes(file.size, locale)}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleReplace}
              disabled={status === 'converting'}
              className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('simple.replace')}
            </button>
          </div>

          {/* Direction Indicator */}
          <div className="my-4 flex items-center justify-center">
            <div className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-recessed)] text-[var(--accent-primary)]">
              <ArrowDown className="h-4 w-4" />
            </div>
          </div>

          {/* Format Combobox */}
          <div>
            <label className="mb-2 block text-xs font-medium tracking-wide text-[var(--ink-secondary)] uppercase">
              {t('simple.convertToLabel')}
            </label>
            <FormatCombobox
              sourceExt={file.ext}
              value={targetFormat}
              onChange={(fmt) => {
                setTargetFormat(fmt);
                if (status === 'done' || status === 'error') {
                  setStatus('idle');
                  setErrorMsg('');
                }
              }}
              showQuickPicks
            />
          </div>

          {/* Error Banner */}
          {status === 'error' && (
            <div
              className="mt-5 flex items-start gap-2.5 rounded-2xl border p-3.5 text-sm"
              style={{
                backgroundColor: 'var(--error-soft)',
                borderColor: 'var(--error-border)',
                color: 'var(--ink-primary)',
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--error)]" />
              <span>{errorMsg || t('simple.errorFallback')}</span>
            </div>
          )}

          {/* Done Card */}
          {status === 'done' && outputs.length > 0 && (
            <div
              className="mt-5 rounded-2xl border p-4"
              style={{
                backgroundColor: 'var(--success-soft)',
                borderColor: 'var(--success-border)',
              }}
            >
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--success)]" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[var(--ink-primary)]">
                    {outputs.length === 1
                      ? t('simple.doneSingle', { name: outputs[0].outputName })
                      : t('simple.doneMultiple', { count: outputs.length })}
                  </p>
                  <p className="font-mono-tabular mt-1 text-xs text-[var(--ink-secondary)]">
                    {formatBytes(file.size, locale)} → {formatBytes(totalOutSize, locale)}
                  </p>
                  {isTauriRuntime() && (
                    <p
                      className="mt-1 truncate text-xs text-[var(--ink-muted)]"
                      title={outputs[0].outputPath}
                    >
                      {outputs[0].outputPath}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {!isTauriRuntime() && (
                      <button
                        type="button"
                        onClick={() => downloadConvertedFile(outputs[0])}
                        className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                      >
                        <Download className="h-3.5 w-3.5 text-[var(--success)]" />
                        {t('simple.download')}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleOpenOutput(outputs[0])}
                      className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                    >
                      <ExternalLink className="h-3.5 w-3.5 text-[var(--success)]" />
                      {t('simple.openFile')}
                    </button>

                    {canShareFile(outputs[0]) && (
                      <button
                        type="button"
                        onClick={() => handleShareOutput(outputs[0])}
                        className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                      >
                        <Share2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        {t('simple.share')}
                      </button>
                    )}

                    {isTauriRuntime() && (
                      <button
                        type="button"
                        onClick={() => handleRevealOutput(outputs[0])}
                        className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        {t('simple.showInFolder')}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleReset}
                      className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                    >
                      {t('simple.anotherFile')}
                    </button>
                  </div>

                  {actionError && (
                    <p className="mt-2.5 text-xs text-[var(--error)]">{actionError}</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Primary Action */}
          <div className="mt-6">
            <button
              type="button"
              onClick={handleConvert}
              disabled={!targetFormat || status === 'converting'}
              className="interactive-btn btn-copper flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3.5 text-sm font-semibold sm:text-base"
            >
              <Sparkles className="h-4 w-4" />
              {status === 'converting'
                ? t('simple.convertingTo', { format: targetLabel })
                : t('simple.convertTo', { format: targetLabel })}
            </button>

            {status === 'converting' && (
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-recessed)]">
                <div className="h-full w-2/3 animate-pulse rounded-full bg-[var(--accent-primary)]" />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
