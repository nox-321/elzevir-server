import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, formatError } from '../api';
import { setLanguageChoice, t } from '../i18n/language';
import { ReaderEngine, type EngineHandlers, type ReaderLocation } from './engine';
import { BookError, openBook } from './openBook';
import { chooseStart, type ReadingStart } from './position';
import { ProgressSaver } from './progressSaver';

export type ReaderStatus =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'signed-out' }
  | { kind: 'error'; message: string };

/** Position prise sur la liseuse à l'ouverture, avec celle du web où l'on peut revenir. */
export interface DeviceStart {
  percentage: number;
  device: string;
  web: Extract<ReadingStart, { kind: 'locator' }> | null;
}

interface UseReaderOptions extends Omit<EngineHandlers, 'onLocation'> {
  onMoved: () => void;
  /** Applique les réglages au lecteur avant la première page. */
  configure: (engine: ReaderEngine) => void;
}

/** Ouvre le livre, reprend la lecture et enregistre la position. */
export function useReader(bookId: number | null, options: UseReaderOptions) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ReaderEngine | null>(null);
  const saverRef = useRef<ProgressSaver | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [status, setStatus] = useState<ReaderStatus>({ kind: 'loading' });
  const [title, setTitle] = useState('');
  const [location, setLocation] = useState<ReaderLocation | null>(null);
  const [deviceStart, setDeviceStart] = useState<DeviceStart | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (bookId === null) {
      setStatus({ kind: 'error', message: t('reader.bookNotFound') });
      return;
    }
    const id = bookId;
    let current = true;
    let engine: ReaderEngine | null = null;
    setStatus({ kind: 'loading' });
    setDeviceStart(null);

    const saver = new ProgressSaver({
      send: (position, keepalive) => api.saveReadingPosition(id, position, keepalive),
      onError: (error) => {
        if (!current) return;
        if (error instanceof ApiError && error.status === 401) setSaveError(t('reader.positionSignedOut'));
        else setSaveError(error === null ? null : t('reader.positionNotSaved'));
      },
    });
    saverRef.current = saver;

    async function open(): Promise<void> {
      // La langue du compte est connue avant le premier message ; un échec est signalé par les autres requêtes.
      const account = api.me().then(({ language }) => setLanguageChoice(language), () => undefined);
      const [detail, state, file] = await Promise.all([api.getBook(id), api.readingState(id), api.bookFile(id)]).finally(() => account);
      if (!current) return;
      setTitle(detail.title);
      const book = await openBook(file);
      const host = hostRef.current;
      if (!current || !host) {
        book.destroy();
        return;
      }
      engine = await ReaderEngine.create(host, book, {
        onLocation: (next, moved) => {
          if (!current) return;
          setLocation(next);
          if (!moved) return;
          saver.update({ percentage: next.percentage, locator: next.locator });
          setDeviceStart(null);
          optionsRef.current.onMoved();
        },
        onCenterTap: () => optionsRef.current.onCenterTap(),
        onExternalLink: (url) => optionsRef.current.onExternalLink(url),
        onKeyDown: (event) => optionsRef.current.onKeyDown(event),
      });
      engineRef.current = engine;
      optionsRef.current.configure(engine);
      const start = chooseStart(state);
      await engine.start(start);
      if (!current) return;
      if (start.kind === 'percentage') {
        const web = chooseStart({ web: state.web, device: null });
        setDeviceStart({ percentage: start.percentage, device: start.device, web: web.kind === 'locator' ? web : null });
      }
      setStatus({ kind: 'ready' });
    }

    open().catch((error: unknown) => {
      if (!current) return;
      if (error instanceof ApiError && error.status === 401) setStatus({ kind: 'signed-out' });
      else {
        console.error(error);
        const known = error instanceof ApiError || error instanceof BookError;
        setStatus({ kind: 'error', message: known ? formatError(error) : t('reader.cannotDisplay') });
      }
    });

    function flushWhenHidden(): void {
      if (document.visibilityState === 'hidden') saver.flush();
    }
    function flush(): void {
      saver.flush();
    }
    document.addEventListener('visibilitychange', flushWhenHidden);
    window.addEventListener('pagehide', flush);

    return () => {
      current = false;
      saver.flush();
      document.removeEventListener('visibilitychange', flushWhenHidden);
      window.removeEventListener('pagehide', flush);
      engine?.destroy();
      engineRef.current = null;
    };
  }, [bookId, attempt]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  /** À appeler avant de quitter la page par une commande du lecteur. */
  const flush = useCallback(() => saverRef.current?.flush(), []);

  return { hostRef, engineRef, status, title, location, deviceStart, setDeviceStart, saveError, retry, flush };
}
