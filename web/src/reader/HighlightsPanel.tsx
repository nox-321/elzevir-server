import type { CSSProperties } from 'react';
import type { PlacedHighlight } from '../api';
import { PencilIcon } from '../components/Icons';
import { useTranslate } from '../i18n/useTranslate';
import { highlightHex } from './highlightColors';
import { ReaderPanel } from './ReaderPanel';

interface HighlightsPanelProps {
  items: readonly PlacedHighlight[];
  onSelect: (item: PlacedHighlight) => void;
  onEdit: (id: string) => void;
  onClose: () => void;
}

/** Surlignages et notes du livre, ceux des liseuses compris. */
export function HighlightsPanel({ items, onSelect, onEdit, onClose }: HighlightsPanelProps) {
  const t = useTranslate();
  return (
    <ReaderPanel title={t('highlights.title')} onClose={onClose}>
      <div className="reader-panel-body">
        {items.length === 0 && <p className="muted">{t('reader.noHighlights')}</p>}
        <ul className="toc-list">
          {items.map((item) => (
            <li key={item.id} className="reader-highlight" style={{ '--dot': highlightHex(item.color) } as CSSProperties}>
              <button type="button" className="toc-item" onClick={() => (item.text === null && item.pos0 === null ? onEdit(item.id) : onSelect(item))}>
                <span className="reader-highlight-text">{item.text ?? item.note}</span>
                {item.text !== null && item.note && <span className="reader-highlight-note">{item.note}</span>}
              </button>
              <button type="button" className="btn-plain" aria-label={t('reader.highlightEdit')} onClick={() => onEdit(item.id)}>
                <PencilIcon />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </ReaderPanel>
  );
}
