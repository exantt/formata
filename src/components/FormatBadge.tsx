import React from 'react';
import { FORMATS, FormatCategory, normalizeExtension } from '../core/formats';

interface FormatBadgeProps {
  ext: string;
  size?: 'sm' | 'md' | 'lg';
}

export const FormatBadge: React.FC<FormatBadgeProps> = ({ ext, size = 'md' }) => {
  const norm = normalizeExtension(ext);
  const category: FormatCategory = norm ? FORMATS[norm].category : 'document';
  const label = (norm ? FORMATS[norm].label : ext.toUpperCase()) || 'FILE';

  const colorStyle =
    category === 'image'
      ? {
          color: 'var(--img-accent)',
          backgroundColor: 'var(--img-soft)',
          borderColor: 'var(--img-border)',
        }
      : {
          color: 'var(--doc-accent)',
          backgroundColor: 'var(--doc-soft)',
          borderColor: 'var(--doc-border)',
        };

  const sizeClass =
    size === 'sm'
      ? 'px-1.5 py-0.5 text-[11px] rounded-md'
      : size === 'lg'
        ? 'px-3 py-1.5 text-sm rounded-lg'
        : 'px-2 py-1 text-xs rounded-md';

  return (
    <span
      className={`font-mono-tabular inline-flex items-center justify-center border font-medium tracking-wide uppercase select-none shrink-0 ${sizeClass}`}
      style={colorStyle}
    >
      {label}
    </span>
  );
};
