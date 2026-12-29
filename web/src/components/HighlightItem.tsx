import type { Highlight } from '../api';
import { formatDeviceDay } from '../format';
import { highlightHex } from '../reader/highlightColors';
import { useTranslate } from '../i18n/useTranslate';

export function HighlightItem({ item }: { item: Highlight }) {
  const t = useTranslate();
  const origin = [
    item.chapter,
    item.page && t('highlights.page', { page: item.page }),
    item.created_at && formatDeviceDay(item.created_at),
  ].filter(Boolean);
  return (
    <li className="highlight">
      {item.text && <blockquote style={{ borderColor: highlightHex(item.color) }}>{item.text}</blockquote>}
      {item.note && (
        <p className="highlight-note">
          <span className="sr-only">{t('highlights.note')} </span>
          {item.note}
        </p>
      )}
      {origin.length > 0 && <p className="highlight-origin">{origin.join(' · ')}</p>}
    </li>
  );
}
