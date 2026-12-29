import { useSyncExternalStore } from 'react';
import { BookCover } from '../components/BookCover';
import { BackIcon, ReadingIcon, TrashIcon } from '../components/Icons';
import { formatFileSize, formatPercent } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { canKeep, dropBook, getOffline, subscribeToOffline } from '../offline/books';
import { readPath } from '../routes';

interface OfflineScreenProps {
  onBack?: () => void;
  /** L'application s'est ouverte sans réponse du serveur. */
  onRetry?: () => void;
}

/** Livres gardés sur cet appareil : ceux que l'on peut lire sans réseau. */
export function OfflineScreen({ onBack, onRetry }: OfflineScreenProps) {
  const t = useTranslate();
  const { books, downloads } = useSyncExternalStore(subscribeToOffline, getOffline);
  return (
    <div className="offline">
      {onBack && (
        <header className="detail-head">
          <button type="button" className="btn-plain" aria-label={t('common.back')} onClick={onBack}>
            <BackIcon size={24} />
          </button>
        </header>
      )}
      <h1>{t('offline.title')}</h1>
      {onRetry && (
        <div className="load-error">
          <p role="status">{t('offline.unreachable')}</p>
          <button type="button" className="btn" onClick={onRetry}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {!canKeep ? (
        <p className="muted">{t('offline.unsupported')}</p>
      ) : (
        <>
          <p className="muted">{books.length === 0 ? t('offline.empty') : t('offline.about')}</p>
          <ul className="offline-list">
            {books.map((book) => {
              const fraction = downloads.get(book.id);
              return (
                <li key={book.id}>
                  <div className="offline-cover">
                    <BookCover src={book.cover} title={book.title} authors="" format={book.format} compact />
                  </div>
                  <div className="offline-text">
                    <h2>{book.title}</h2>
                    <p>{book.authors}</p>
                    <p>
                      {book.ready
                        ? formatFileSize(book.size)
                        : fraction === undefined
                          ? t('offline.partial')
                          : t('offline.downloading', { percent: formatPercent(Math.round(fraction * 100)) })}
                    </p>
                  </div>
                  {book.ready && (
                    <a className="btn-plain" href={readPath(book.id)} aria-label={t('offline.readNamed', { title: book.title })}>
                      <ReadingIcon size={22} />
                    </a>
                  )}
                  <button type="button" className="btn-plain" aria-label={t('offline.removeNamed', { title: book.title })} onClick={() => void dropBook(book.id)}>
                    <TrashIcon size={20} />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
