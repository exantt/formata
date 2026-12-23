import React, { useState } from 'react';
import { FileUp, Plus } from 'lucide-react';
import { filesFromBrowserList, pickFilesDialog, SelectedFileItem } from '../core/platformBridge';
import { useI18n } from '../i18n';

interface DropZoneProps {
  multiple: boolean;
  compact?: boolean;
  isExternalDragHover?: boolean;
  acceptExtensions?: string[];
  customPrompt?: string;
  customHint?: string;
  formatTags?: string[];
  onFilesAdded: (items: SelectedFileItem[]) => void;
}

export const DropZone: React.FC<DropZoneProps> = ({
  multiple,
  compact = false,
  isExternalDragHover = false,
  acceptExtensions,
  customPrompt,
  customHint,
  formatTags,
  onFilesAdded,
}) => {
  const { t } = useI18n();
  const [isHtmlDragOver, setIsHtmlDragOver] = useState(false);
  const dragging = isHtmlDragOver || isExternalDragHover;

  const handleBrowse = async () => {
    const picked = await pickFilesDialog(multiple, acceptExtensions);
    if (picked.length > 0) {
      onFilesAdded(picked);
    }
  };

  const handleHtmlDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsHtmlDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const items = filesFromBrowserList(e.dataTransfer.files);
      onFilesAdded(multiple ? items : items.slice(0, 1));
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={multiple ? t('dropZone.ariaMultiple') : t('dropZone.ariaSingle')}
      onClick={handleBrowse}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          void handleBrowse();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsHtmlDragOver(true);
      }}
      onDragLeave={() => setIsHtmlDragOver(false)}
      onDrop={handleHtmlDrop}
      className={`interactive-btn surface-recessed group cursor-pointer rounded-2xl border-2 border-dashed text-center focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] focus-visible:outline-offset-2 ${
        compact ? 'px-5 py-5' : 'px-6 py-12 sm:py-16'
      } ${
        dragging
          ? 'border-[var(--accent-primary)] bg-[rgba(224,109,59,0.08)]'
          : 'border-[rgba(243,239,230,0.16)] hover:border-[var(--accent-border)] hover:bg-[rgba(243,239,230,0.02)]'
      }`}
    >
      <div
        className={`mx-auto flex items-center justify-center rounded-2xl border transition-transform duration-200 group-hover:scale-105 ${
          compact ? 'mb-2.5 h-10 w-10' : 'mb-4 h-14 w-14'
        } ${
          dragging
            ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)] text-[var(--accent-primary)]'
            : 'border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--accent-primary)]'
        }`}
      >
        {compact ? <Plus className="h-5 w-5" /> : <FileUp className="h-6 w-6" />}
      </div>

      <p
        className={`font-display font-semibold text-[var(--ink-primary)] ${
          compact ? 'text-sm' : 'text-base sm:text-lg'
        }`}
      >
        {dragging
          ? t('dropZone.dropToAdd')
          : customPrompt
            ? customPrompt
            : multiple
              ? t('dropZone.promptMultiple')
              : t('dropZone.promptSingle')}
      </p>

      <p className="mt-1.5 text-xs text-[var(--ink-secondary)] sm:text-sm">
        {customHint
          ? customHint
          : multiple
            ? t('dropZone.hintMultiple')
            : t('dropZone.hintSingle')}
      </p>

      {!compact && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-1.5">
          {(formatTags ?? ['DOCX', 'PDF', 'MD', 'HTML', 'RTF', 'TXT', 'JPG', 'PNG', 'WEBP', 'SVG']).map(
            (tag) => (
              <span
                key={tag}
                className="font-mono-tabular rounded-md border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]"
              >
                {tag}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
};
