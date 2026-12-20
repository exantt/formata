import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  Link2,
  Loader2,
  RefreshCw,
  Share2,
  Sparkles,
  X,
} from 'lucide-react';
import {
  FORMATS,
  FormatId,
  formatBytes,
  getDefaultTargetForSource,
} from '../core/formats';
import { AssetInlineProgress } from '../core/converters/documentEngine';
import { fetchGithubFile, LoadedGithubFile } from '../core/github';
import {
  canShareFile,
  ConversionJobSettings,
  ConvertOutputRecord,
  convertSingleItem,
  downloadConvertedFile,
  getDefaultOutputDir,
  isTauriRuntime,
  openConvertedFile,
  pickOutputDirectory,
  revealConvertedFile,
  shareConvertedFile,
} from '../core/platformBridge';
import { useI18n } from '../i18n';
import { FormatBadge } from './FormatBadge';
import { FormatCombobox } from './FormatCombobox';

interface GithubModeProps {
  settings: ConversionJobSettings;
  onUpdateSettings: React.Dispatch<React.SetStateAction<ConversionJobSettings>>;
  onRecordHistory: (
    sourceName: string,
    targetExt: FormatId,
    outputs: ConvertOutputRecord[],
  ) => void;
}

const GithubOctocatIcon: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 16 16" className={className} fill="currentColor" aria-hidden="true">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
);

export const GithubMode: React.FC<GithubModeProps> = ({
  settings,
  onUpdateSettings,
  onRecordHistory,
}) => {
  const { locale, t } = useI18n();
  const [urlInput, setUrlInput] = useState('');
  const [fetchStatus, setFetchStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const [fetchError, setFetchError] = useState('');

  const [loaded, setLoaded] = useState<LoadedGithubFile | null>(null);
  const [targetFormat, setTargetFormat] = useState<FormatId | ''>('');
  const [convertStatus, setConvertStatus] = useState<'idle' | 'converting' | 'done' | 'error'>(
    'idle',
  );
  const [convertError, setConvertError] = useState('');
  const [actionError, setActionError] = useState('');
  const [outputs, setOutputs] = useState<ConvertOutputRecord[]>([]);
  const [assetProgress, setAssetProgress] = useState<AssetInlineProgress | null>(null);
  const [defaultOutputDir, setDefaultOutputDir] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    getDefaultOutputDir().then((dir) => {
      if (dir) setDefaultOutputDir(dir);
    });
  }, []);

  const handleLoadUrl = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (fetchStatus === 'loading' || convertStatus === 'converting') return;

    setFetchStatus('loading');
    setFetchError('');
    setConvertError('');
    setActionError('');
    setOutputs([]);
    setAssetProgress(null);

    try {
      const result = await fetchGithubFile(urlInput);
      setLoaded(result);
      setTargetFormat(getDefaultTargetForSource(result.item.ext));
      setFetchStatus('idle');
      setConvertStatus('idle');
    } catch (err) {
      setFetchStatus('error');
      setFetchError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConvert = async () => {
    if (!loaded || !targetFormat || convertStatus === 'converting') return;
    setConvertStatus('converting');
    setConvertError('');
    setActionError('');
    setOutputs([]);
    setAssetProgress(null);

    try {
      const res = await convertSingleItem(
        loaded.item,
        targetFormat,
        settings,
        (prog) => setAssetProgress(prog),
      );
      setOutputs(res);
      setConvertStatus('done');
      onRecordHistory(
        `${loaded.parsed.owner}/${loaded.parsed.repo}: ${loaded.item.name}`,
        targetFormat,
        res,
      );
    } catch (err) {
      setConvertStatus('error');
      setConvertError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleReset = () => {
    setLoaded(null);
    setTargetFormat('');
    setConvertStatus('idle');
    setConvertError('');
    setActionError('');
    setFetchError('');
    setOutputs([]);
    setAssetProgress(null);
  };

  const handleChooseDir = async () => {
    const dir = await pickOutputDirectory();
    if (dir) {
      onUpdateSettings((prev) => ({ ...prev, outputDir: dir }));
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

  const targetLabel = targetFormat ? FORMATS[targetFormat].label : '...';
  const totalOutSize = outputs.reduce((acc, o) => acc + o.outputSize, 0);

  const isFetchingImages =
    convertStatus === 'converting' &&
    assetProgress !== null &&
    assetProgress.total > 0 &&
    assetProgress.loaded + assetProgress.failed < assetProgress.total;

  const activeDirLabel =
    settings.outputDir || defaultOutputDir || t('github.defaultDownloadsDir');

  return (
    <section className="mx-auto w-full max-w-2xl px-4 py-6 sm:px-6 sm:py-10">
      <div className="mb-6 text-center">
        <h1 className="font-display text-2xl font-semibold text-[var(--ink-primary)] sm:text-3xl">
          {t('github.title')}
        </h1>
        <p className="mt-2 text-sm text-[var(--ink-secondary)]">
          {t('github.subtitle')}
        </p>
      </div>

      {!loaded ? (
        <div className="surface-elevated rounded-3xl p-5 sm:p-7">
          <form onSubmit={handleLoadUrl} className="space-y-4">
            <div>
              <label
                htmlFor="github-file-url"
                className="mb-2 block text-xs font-medium tracking-wide text-[var(--ink-secondary)] uppercase"
              >
                {t('github.urlLabel')}
              </label>

              <div className="flex flex-col gap-2.5 sm:flex-row">
                <div className="surface-recessed flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl px-3.5 py-2.5 transition-[border-color,box-shadow] duration-150 focus-within:border-[var(--accent-primary)] focus-within:ring-2 focus-within:ring-[rgba(224,109,59,0.22)] hover:border-[var(--border-strong)]">
                  <GithubOctocatIcon className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                  <input
                    id="github-file-url"
                    type="text"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    value={urlInput}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      if (fetchStatus === 'error') {
                        setFetchStatus('idle');
                        setFetchError('');
                      }
                    }}
                    placeholder="https://github.com/owner/repo/blob/main/README.md"
                    disabled={fetchStatus === 'loading'}
                    className="w-full min-w-0 bg-transparent text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none sm:text-[13px]"
                  />
                  {urlInput && fetchStatus !== 'loading' && (
                    <button
                      type="button"
                      onClick={() => {
                        setUrlInput('');
                        setFetchStatus('idle');
                        setFetchError('');
                      }}
                      aria-label={t('github.clearUrlAria')}
                      className="interactive-btn rounded-md p-1 text-[var(--ink-muted)] hover:bg-[rgba(243,239,230,0.08)] hover:text-[var(--ink-primary)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={!urlInput.trim() || fetchStatus === 'loading'}
                  className="interactive-btn btn-copper inline-flex shrink-0 items-center justify-center gap-2 rounded-2xl px-5 py-2.5 text-sm font-semibold"
                >
                  {fetchStatus === 'loading' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t('github.loading')}</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="h-4 w-4" />
                      <span>{t('github.load')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="surface-recessed rounded-2xl px-4 py-3 text-xs text-[var(--ink-secondary)]">
              <p className="leading-relaxed">
                {t('github.supportedPrefix')}{' '}
                <code className="font-mono-tabular rounded bg-[rgba(243,239,230,0.06)] px-1.5 py-0.5 text-[var(--ink-primary)]">
                  github.com/.../blob/...
                </code>
                ,{' '}
                <code className="font-mono-tabular rounded bg-[rgba(243,239,230,0.06)] px-1.5 py-0.5 text-[var(--ink-primary)]">
                  raw.githubusercontent.com/...
                </code>{' '}
                {t('github.supportedAnd')}{' '}
                <code className="font-mono-tabular rounded bg-[rgba(243,239,230,0.06)] px-1.5 py-0.5 text-[var(--ink-primary)]">
                  gist.githubusercontent.com/...
                </code>
                {t('github.supportedSuffix')}
              </p>
            </div>

            {fetchStatus === 'error' && (
              <div
                className="flex items-start gap-2.5 rounded-2xl border p-3.5 text-sm"
                style={{
                  backgroundColor: 'var(--error-soft)',
                  borderColor: 'var(--error-border)',
                  color: 'var(--ink-primary)',
                }}
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--error)]" />
                <span>{fetchError || t('github.fetchErrorFallback')}</span>
              </div>
            )}
          </form>
        </div>
      ) : (
        <div className="surface-elevated rounded-3xl p-5 sm:p-7">
          {/* Loaded GitHub File Card */}
          <div className="surface-recessed rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <FormatBadge ext={loaded.item.ext} size="lg" />
                <div className="min-w-0">
                  <p
                    className="truncate text-sm font-medium text-[var(--ink-primary)] sm:text-base"
                    title={loaded.item.name}
                  >
                    {loaded.item.name}
                  </p>
                  <p className="font-mono-tabular text-xs text-[var(--ink-secondary)]">
                    {formatBytes(loaded.item.size, locale)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <a
                  href={loaded.parsed.canonicalPageUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium"
                  title={t('github.openOnGithubTitle')}
                >
                  <ExternalLink className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
                  <span className="hidden sm:inline">GitHub</span>
                </a>
                <button
                  type="button"
                  onClick={handleReset}
                  disabled={convertStatus === 'converting'}
                  className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('github.anotherLink')}
                </button>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3 text-xs text-[var(--ink-secondary)]">
              <span className="font-mono-tabular inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[rgba(243,239,230,0.03)] px-2 py-0.5 text-[var(--ink-primary)]">
                <GithubOctocatIcon className="h-3 w-3 text-[var(--accent-primary)]" />
                {loaded.parsed.owner}/{loaded.parsed.repo}
              </span>
              <span className="font-mono-tabular inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[rgba(243,239,230,0.03)] px-2 py-0.5">
                <GitBranch className="h-3 w-3 text-[var(--ink-muted)]" />
                {loaded.parsed.ref}
              </span>
              <span
                className="font-mono-tabular min-w-0 truncate text-[11px] text-[var(--ink-muted)]"
                title={loaded.parsed.filePath}
              >
                {loaded.parsed.filePath}
              </span>
            </div>
          </div>

          {/* Detected Repository Images Pill */}
          {loaded.detectedImageCount > 0 && (
            <div
              className="mt-3 flex items-center gap-2 rounded-2xl border px-3.5 py-2.5 text-xs"
              style={{
                backgroundColor: 'var(--doc-soft)',
                borderColor: 'var(--doc-border)',
                color: 'var(--ink-primary)',
              }}
            >
              <ImageIcon className="h-4 w-4 shrink-0 text-[var(--doc-accent)]" />
              <span>
                {t('github.detectedImagesPrefix')}{' '}
                <strong className="font-mono-tabular font-semibold">
                  {loaded.detectedImageCount}
                </strong>{' '}
                {t('github.detectedImagesSuffix')}
              </span>
            </div>
          )}

          {/* Output Directory Row (Tauri Desktop) */}
          {isTauriRuntime() && (
            <div className="surface-recessed mt-3 flex items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-[11px] font-medium tracking-wide text-[var(--ink-muted)] uppercase">
                  {t('github.outputFolderLabel')}
                </p>
                <p
                  className="font-mono-tabular truncate text-xs text-[var(--ink-secondary)]"
                  title={activeDirLabel}
                >
                  {activeDirLabel}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {settings.outputDir && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSettings((prev) => ({ ...prev, outputDir: null }))
                    }
                    disabled={convertStatus === 'converting'}
                    aria-label={t('github.resetFolderAria')}
                    title={t('github.resetFolderTitle')}
                    className="interactive-btn btn-secondary rounded-xl p-1.5 text-xs"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleChooseDir}
                  disabled={convertStatus === 'converting'}
                  className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  {t('github.folderButton')}
                </button>
              </div>
            </div>
          )}

          {/* Direction Indicator */}
          <div className="my-4 flex items-center justify-center">
            <div className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-recessed)] text-[var(--accent-primary)]">
              <ArrowDown className="h-4 w-4" />
            </div>
          </div>

          {/* Format Combobox */}
          <div>
            <label className="mb-2 block text-xs font-medium tracking-wide text-[var(--ink-secondary)] uppercase">
              {t('github.convertToLabel')}
            </label>
            <FormatCombobox
              sourceExt={loaded.item.ext}
              value={targetFormat}
              onChange={(fmt) => {
                setTargetFormat(fmt);
                if (convertStatus === 'done' || convertStatus === 'error') {
                  setConvertStatus('idle');
                  setConvertError('');
                }
              }}
              showQuickPicks
            />
          </div>

          {/* Error Banner */}
          {convertStatus === 'error' && (
            <div
              className="mt-5 flex items-start gap-2.5 rounded-2xl border p-3.5 text-sm"
              style={{
                backgroundColor: 'var(--error-soft)',
                borderColor: 'var(--error-border)',
                color: 'var(--ink-primary)',
              }}
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--error)]" />
              <span>{convertError || t('github.convertErrorFallback')}</span>
            </div>
          )}

          {/* Done Card */}
          {convertStatus === 'done' && outputs.length > 0 && (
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
                      ? t('github.doneSingle', { name: outputs[0].outputName })
                      : t('github.doneMultiple', { count: outputs.length })}
                  </p>
                  <p className="font-mono-tabular mt-1 text-xs text-[var(--ink-secondary)]">
                    {formatBytes(loaded.item.size, locale)} → {formatBytes(totalOutSize, locale)}
                  </p>
                  {assetProgress && assetProgress.total > 0 && (
                    <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                      {t('github.embeddedImagesLabel')}{' '}
                      <span className="font-mono-tabular font-medium text-[var(--ink-primary)]">
                        {t('github.embeddedImagesOf', {
                          loaded: assetProgress.loaded,
                          total: assetProgress.total,
                        })}
                      </span>
                      {assetProgress.failed > 0 && (
                        <span className="text-[var(--ink-muted)]">
                          {' '}
                          {t('github.embeddedImagesFailed', { failed: assetProgress.failed })}
                        </span>
                      )}
                    </p>
                  )}
                  {isTauriRuntime() && (
                    <p
                      className="mt-1 truncate text-xs text-[var(--ink-muted)]"
                      title={outputs[0].outputPath}
                    >
                      {outputs[0].outputPath}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {!isTauriRuntime() && outputs.length === 1 && (
                      <button
                        type="button"
                        onClick={() => downloadConvertedFile(outputs[0])}
                        className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                      >
                        <Download className="h-3.5 w-3.5 text-[var(--success)]" />
                        {t('github.download')}
                      </button>
                    )}

                    {!isTauriRuntime() &&
                      outputs.length > 1 &&
                      outputs.map((out, idx) => (
                        <button
                          key={out.outputName + idx}
                          type="button"
                          onClick={() => downloadConvertedFile(out)}
                          className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                        >
                          <Download className="h-3.5 w-3.5 text-[var(--success)]" />
                          {out.outputName}
                        </button>
                      ))}

                    <button
                      type="button"
                      onClick={() => handleOpenOutput(outputs[0])}
                      className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                    >
                      <ExternalLink className="h-3.5 w-3.5 text-[var(--success)]" />
                      {t('github.openFile')}
                    </button>

                    {outputs.length === 1 && canShareFile(outputs[0]) && (
                      <button
                        type="button"
                        onClick={() => handleShareOutput(outputs[0])}
                        className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                      >
                        <Share2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        {t('github.share')}
                      </button>
                    )}

                    {isTauriRuntime() && (
                      <button
                        type="button"
                        onClick={() => handleRevealOutput(outputs[0])}
                        className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                        {t('github.showInFolder')}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleReset}
                      className="interactive-btn btn-secondary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                    >
                      {t('github.anotherFile')}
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
              disabled={!targetFormat || convertStatus === 'converting'}
              className="interactive-btn btn-copper flex w-full items-center justify-center gap-2 rounded-2xl px-5 py-3.5 text-sm font-semibold sm:text-base"
            >
              {convertStatus === 'converting' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {convertStatus === 'converting'
                ? isFetchingImages && assetProgress
                  ? t('github.fetchingImages', {
                      done: assetProgress.loaded + assetProgress.failed,
                      total: assetProgress.total,
                    })
                  : t('github.convertingTo', { format: targetLabel })
                : t('github.convertTo', { format: targetLabel })}
            </button>

            {convertStatus === 'converting' && (
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-recessed)]">
                {isFetchingImages && assetProgress ? (
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200"
                    style={{
                      width: `${Math.max(
                        10,
                        Math.round(
                          ((assetProgress.loaded + assetProgress.failed) /
                            assetProgress.total) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                ) : (
                  <div className="h-full w-2/3 animate-pulse rounded-full bg-[var(--accent-primary)]" />
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
