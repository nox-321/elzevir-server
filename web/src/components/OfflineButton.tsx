import { useSyncExternalStore } from 'react';
import type { Book } from '../api';
import { formatFileSize, formatPercent } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { canKeep, dropBook, getOffline, keepBook, subscribeToOffline } from '../offline/books';
import { DownloadIcon } from './Icons';

/** Garde le livre sur cet appareil, ou l'en retire. */
export function OfflineButton({ book }: { book: Book }) {
  const t = useTranslate();
  const { books, downloads } = useSyncExternalStore(subscribeToOffline, getOffline);
  if (!canKeep) return null;
  const kept = books.find(({ id }) => id === book.id);
  const fraction = downloads.get(book.id);
  const isDownloading = fraction !== undefined && kept?.ready !== true;
  const hint = isDownloading
    ? t('offline.downloading', { percent: formatPercent(Math.round(fraction * 100)) })
    : kept
      ? kept.ready
        ? t('offline.ready', { size: formatFileSize(kept.size) })
        : t('offline.partial')
      : t('offline.keepHint');
  return (
    <div className="detail-offline">
      {kept && !kept.ready && !isDownloading && (
        <button type="button" className="btn" onClick={() => void keepBook(book)}>
          <DownloadIcon />
          {t('offline.resume')}
        </button>
      )}
      <button type="button" className="btn" onClick={() => void (kept || isDownloading ? dropBook(book.id) : keepBook(book))}>
        {!kept && !isDownloading && <DownloadIcon />}
        {t(isDownloading ? 'common.cancel' : kept ? 'offline.remove' : 'offline.keep')}
      </button>
      <p role="status">{hint}</p>
    </div>
  );
}
