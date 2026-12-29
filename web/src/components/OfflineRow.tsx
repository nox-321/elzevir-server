import { useSyncExternalStore, type MouseEvent } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { getOffline, subscribeToOffline } from '../offline/books';
import { OFFLINE_PATH } from '../routes';
import { ChevronIcon } from './Icons';

/** Accès, dans les réglages, aux livres gardés sur cet appareil. */
export function OfflineRow({ onNavigate }: { onNavigate: (path: string) => void }) {
  const t = useTranslate();
  const { books } = useSyncExternalStore(subscribeToOffline, getOffline);

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(OFFLINE_PATH);
  }

  return (
    <div className="settings-row">
      <a className="settings-row-btn" href={OFFLINE_PATH} onClick={handleClick}>
        <span className="settings-row-text">
          <span className="settings-row-title">{t('offline.title')}</span>
          <span className="settings-row-hint">{books.length === 0 ? t('offline.none') : t('offline.count', { count: books.length })}</span>
        </span>
        <ChevronIcon className="corrections-chevron" />
      </a>
    </div>
  );
}
