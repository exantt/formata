import { useCallback, useEffect, useState } from 'react';
import { AppMode, TopBar } from './components/TopBar';
import { SimpleMode } from './components/SimpleMode';
import { DetailedMode, HistoryEntry } from './components/DetailedMode';
import { CompressMode } from './components/CompressMode';
import { GithubMode } from './components/GithubMode';
import { FormatsModal } from './components/FormatsModal';
import { FormatId } from './core/formats';
import { useI18n } from './i18n';
import {
  ConversionJobSettings,
  ConvertOutputRecord,
  SelectedFileItem,
  subscribeTauriFileDrop,
} from './core/platformBridge';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function App() {
  const { locale, t } = useI18n();
  const [mode, setMode] = useState<AppMode>('simple');
  const [formatsOpen, setFormatsOpen] = useState(false);
  const [isExternalDragHover, setIsExternalDragHover] = useState(false);
  const [droppedSimpleFile, setDroppedSimpleFile] = useState<SelectedFileItem | null>(null);
  const [droppedCompressFile, setDroppedCompressFile] = useState<SelectedFileItem | null>(null);
  const [droppedBatchFiles, setDroppedBatchFiles] = useState<SelectedFileItem[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const [settings, setSettings] = useState<ConversionJobSettings>({
    outputDir: null,
    overwrite: false,
    image: {
      quality: 88,
      maxWidth: null,
      svgScale: 2,
    },
    pdf: {
      pageSize: 'A4',
      orientation: 'portrait',
      imageScale: 2,
      imageQuality: 88,
    },
  });

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    subscribeTauriFileDrop(
      (items) => {
        if (mode === 'simple') {
          if (items.length > 1) {
            setMode('detailed');
            setDroppedBatchFiles(items);
          } else if (items[0]) {
            setDroppedSimpleFile(items[0]);
          }
        } else if (mode === 'compress') {
          if (items[0]) {
            setDroppedCompressFile(items[0]);
          }
        } else if (mode === 'github') {
          if (items.length > 1) {
            setMode('detailed');
            setDroppedBatchFiles(items);
          } else if (items[0]) {
            setMode('simple');
            setDroppedSimpleFile(items[0]);
          }
        } else {
          setDroppedBatchFiles(items);
        }
      },
      (hovering) => setIsExternalDragHover(hovering),
    ).then((fn) => {
      unlisten = fn;
    });

    return () => {
      if (unlisten) unlisten();
    };
  }, [mode]);

  const recordHistory = useCallback(
    (sourceName: string, targetFormat: FormatId, outputs: ConvertOutputRecord[]) => {
      const now = new Date();
      const timestamp = now.toLocaleTimeString(locale === 'en' ? 'en-US' : 'ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      setHistory((prev) => [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          sourceName,
          targetFormat,
          outputs,
          timestamp,
        },
        ...prev.slice(0, 29),
      ]);
    },
    [locale],
  );

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setInstallPrompt(null);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallPwa = useCallback(async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }, [installPrompt]);

  const consumeSimple = useCallback(() => setDroppedSimpleFile(null), []);
  const consumeCompress = useCallback(() => setDroppedCompressFile(null), []);
  const consumeBatch = useCallback(() => setDroppedBatchFiles([]), []);

  return (
    <div className="relative flex min-h-screen flex-col">
      {/* Subtle Atmospheric Glow & Grain */}
      <div className="app-atmosphere" aria-hidden="true" />
      <svg className="app-grain" aria-hidden="true">
        <filter id="formata-noise">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.82"
            numOctaves="3"
            stitchTiles="stitch"
          />
        </filter>
        <rect width="100%" height="100%" filter="url(#formata-noise)" />
      </svg>

      <TopBar
        mode={mode}
        onModeChange={setMode}
        onOpenFormats={() => setFormatsOpen(true)}
        canInstallPwa={Boolean(installPrompt)}
        onInstallPwa={handleInstallPwa}
      />

      <main
        className="relative z-10 flex-1"
        style={{ paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom))' }}
      >
        {mode === 'simple' ? (
          <SimpleMode
            settings={settings}
            isExternalDragHover={isExternalDragHover}
            externalDroppedFile={droppedSimpleFile}
            onConsumeDroppedFile={consumeSimple}
            onRecordHistory={recordHistory}
          />
        ) : mode === 'compress' ? (
          <CompressMode
            settings={settings}
            onUpdateSettings={setSettings}
            isExternalDragHover={isExternalDragHover}
            externalDroppedFile={droppedCompressFile}
            onConsumeDroppedFile={consumeCompress}
            onRecordHistory={recordHistory}
          />
        ) : mode === 'github' ? (
          <GithubMode
            settings={settings}
            onUpdateSettings={setSettings}
            onRecordHistory={recordHistory}
          />
        ) : (
          <DetailedMode
            settings={settings}
            onUpdateSettings={setSettings}
            isExternalDragHover={isExternalDragHover}
            externalDroppedBatch={droppedBatchFiles}
            onConsumeDroppedBatch={consumeBatch}
            history={history}
            onRecordHistory={recordHistory}
          />
        )}
      </main>

      <FormatsModal open={formatsOpen} onClose={() => setFormatsOpen(false)} />

      <div
        aria-label={t('app.versionAria', { version: __APP_VERSION__ })}
        className="font-mono-tabular pointer-events-none fixed right-3 z-20 select-none rounded-lg border border-[var(--border-subtle)] bg-[rgba(20,20,19,0.72)] px-2 py-0.5 text-[11px] text-[var(--ink-muted)] backdrop-blur-sm"
        style={{ bottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
      >
        v{__APP_VERSION__}
      </div>
    </div>
  );
}

export default App;
