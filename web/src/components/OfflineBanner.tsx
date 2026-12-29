import { useSyncExternalStore, type MouseEvent } from 'react';
import { isServerReachable, subscribeToServer } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { getOffline, subscribeToOffline } from '../offline/books';
import { OFFLINE_PATH } from '../routes';
import { ChevronIcon } from './Icons';

/** Le serveur ne répond plus pendant que l'application est ouverte : les livres gardés restent lisibles. */
export function OfflineBanner({ hidden, onNavigate }: { hidden: boolean; onNavigate: (path: string) => void }) {
  const t = useTranslate();
  const isReachable = useSyncExternalStore(subscribeToServer, isServerReachable);
  const { books } = useSyncExternalStore(subscribeToOffline, getOffline);
  if (hidden || isReachable || !books.some(({ ready }) => ready)) return null;

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(OFFLINE_PATH);
  }

  return (
    <a className="corrections-banner" href={OFFLINE_PATH} onClick={handleClick}>
      <span>{t('offline.banner')}</span>
      <ChevronIcon />
    </a>
  );
}
