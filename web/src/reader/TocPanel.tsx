import type { TocItem } from '@foliate/epub.js';
import { useEffect, useRef } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { ReaderPanel } from './ReaderPanel';

interface TocPanelProps {
  items: readonly TocItem[];
  current: TocItem | null;
  onSelect: (href: string) => void;
  onClose: () => void;
}

export function TocPanel({ items, current, onSelect, onClose }: TocPanelProps) {
  const t = useTranslate();
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listRef.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
  }, []);

  return (
    <ReaderPanel title={t('reader.toc')} className="reader-panel--toc" onClose={onClose}>
      <div className="reader-panel-body" ref={listRef}>
        {items.length > 0 ? (
          <TocList items={items} current={current} onSelect={onSelect} />
        ) : (
          <p className="muted">{t('reader.noToc')}</p>
        )}
      </div>
    </ReaderPanel>
  );
}

function TocList({ items, current, onSelect }: Omit<TocPanelProps, 'onClose'>) {
  const t = useTranslate();
  return (
    <ol className="toc-list">
      {items.map((item) => {
        const { href } = item;
        const label = item.label?.trim() || t('reader.untitled');
        return (
          <li key={item.id}>
            {href ? (
              <button type="button" className="toc-item" aria-current={item === current ? 'true' : undefined} onClick={() => onSelect(href)}>
                {label}
              </button>
            ) : (
              <span className="toc-item toc-item--heading">{label}</span>
            )}
            {item.subitems && item.subitems.length > 0 && <TocList items={item.subitems} current={current} onSelect={onSelect} />}
          </li>
        );
      })}
    </ol>
  );
}
