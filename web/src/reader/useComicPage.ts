import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, formatError } from '../api';
import { t } from '../i18n/language';
import { PageCache } from './pageCache';

export type ComicPageState =
  | { kind: 'loading' }
  | { kind: 'ready'; url: string }
  | { kind: 'signed-out' }
  | { kind: 'error'; message: string };

const LOADING: ComicPageState = { kind: 'loading' };

/** Télécharge et décode une page : elle s'affiche ensuite sans attente. */
async function openPage(bookId: number, page: number, signal: AbortSignal): Promise<string> {
  const url = URL.createObjectURL(await api.comicPage(bookId, page, signal));
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(t('comic.unreadablePage'));
  }
  return url;
}

/** Image de la page courante ; la suivante, dans le sens où l'on avance, est chargée d'avance. */
export function useComicPage(bookId: number, page: number, count: number) {
  const cacheRef = useRef<PageCache | null>(null);
  const previousRef = useRef(page);
  const [loaded, setLoaded] = useState<{ page: number; state: ComicPageState }>({ page, state: LOADING });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const cache = new PageCache({ open: (number, signal) => openPage(bookId, number, signal), close: (url) => URL.revokeObjectURL(url) });
    cacheRef.current = cache;
    return () => cache.keep([]);
  }, [bookId]);

  useEffect(() => {
    const cache = cacheRef.current;
    if (!cache) return;
    let current = true;
    const ahead = page < previousRef.current ? page - 1 : page + 1;
    previousRef.current = page;
    cache.keep([page - 1, page, page + 1]);
    const known = cache.peek(page);
    setLoaded({ page, state: known === null ? LOADING : { kind: 'ready', url: known } });
    cache
      .get(page)
      .then((url) => {
        if (current) setLoaded({ page, state: { kind: 'ready', url } });
      })
      .catch((error: unknown) => {
        if (!current) return;
        const signedOut = error instanceof ApiError && error.status === 401;
        setLoaded({ page, state: signedOut ? { kind: 'signed-out' } : { kind: 'error', message: formatError(error) } });
      })
      .then(() => {
        // Un échec sera redit, ou réparé, quand la page sera affichée.
        if (current && ahead >= 1 && ahead <= count) cache.get(ahead).catch(() => undefined);
      });
    return () => {
      current = false;
    };
  }, [bookId, page, count, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { state: loaded.page === page ? loaded.state : LOADING, retry };
}
