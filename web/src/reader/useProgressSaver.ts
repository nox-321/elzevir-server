import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type api } from '../api';
import { t } from '../i18n/language';
import { getOffline, rememberPosition, sendPosition } from '../offline/books';
import { ProgressSaver } from './progressSaver';

/** Enregistre la position au fil de la lecture, et sans attendre quand la page se ferme ou passe en arrière-plan. */
export function useProgressSaver<Position extends Parameters<typeof api.saveReadingPosition>[1]>(bookId: number) {
  const saverRef = useRef<ProgressSaver<Position> | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    const saver = new ProgressSaver<Position>({
      send: (position, keepalive) => sendPosition(bookId, position, keepalive),
      onError: (error) => {
        if (!current) return;
        // Livre gardé hors ligne : la position l'est aussi, et partira au retour du réseau.
        const isWaiting = error instanceof ApiError && error.status === 0 && getOffline().books.some(({ id }) => id === bookId);
        if (isWaiting) return setSaveError(null);
        if (error instanceof ApiError && error.status === 401) setSaveError(t('reader.positionSignedOut'));
        else setSaveError(error === null ? null : t('reader.positionNotSaved'));
      },
    });
    saverRef.current = saver;

    function flushWhenHidden(): void {
      if (document.visibilityState === 'hidden') saver.flush();
    }
    function flushOnHide(): void {
      saver.flush();
    }
    document.addEventListener('visibilitychange', flushWhenHidden);
    window.addEventListener('pagehide', flushOnHide);
    window.addEventListener('online', flushOnHide);
    return () => {
      current = false;
      saver.flush();
      document.removeEventListener('visibilitychange', flushWhenHidden);
      window.removeEventListener('pagehide', flushOnHide);
      window.removeEventListener('online', flushOnHide);
    };
  }, [bookId]);

  const save = useCallback(
    (position: Position) => {
      rememberPosition(bookId, position);
      saverRef.current?.update(position);
    },
    [bookId],
  );
  /** À appeler avant de quitter la page par une commande du lecteur. */
  const flush = useCallback(() => saverRef.current?.flush(), []);
  return { save, flush, saveError };
}
