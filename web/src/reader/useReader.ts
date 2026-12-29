import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type ReadingPosition } from '../api';
import { ReaderEngine, type EngineHandlers, type ReaderLocation } from './engine';
import { pendingPosition } from '../offline/books';
import { withPending } from '../offline/positions';
import { openBook } from './openBook';
import { chooseStart, type ReadingStart } from './position';
import { statusOfError, type ReaderStatus } from './status';
import { useProgressSaver } from './useProgressSaver';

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
export function useReader(bookId: number, options: UseReaderOptions) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ReaderEngine | null>(null);
  const { save, flush, saveError } = useProgressSaver<ReadingPosition>(bookId);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [status, setStatus] = useState<ReaderStatus>({ kind: 'loading' });
  const [location, setLocation] = useState<ReaderLocation | null>(null);
  const [deviceStart, setDeviceStart] = useState<DeviceStart | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    let engine: ReaderEngine | null = null;
    setStatus({ kind: 'loading' });
    setDeviceStart(null);

    async function open(): Promise<void> {
      const [saved, file] = await Promise.all([api.readingState(bookId), api.bookFile(bookId)]);
      const state = withPending(saved, pendingPosition(bookId));
      if (!current) return;
      const { book, readText } = await openBook(file);
      const host = hostRef.current;
      if (!current || !host) {
        book.destroy();
        return;
      }
      engine = await ReaderEngine.create(host, book, readText, {
        onLocation: (next, moved) => {
          if (!current) return;
          setLocation(next);
          if (!moved) return;
          save({ percentage: next.percentage, locator: next.locator });
          setDeviceStart(null);
          optionsRef.current.onMoved();
        },
        onCenterTap: () => optionsRef.current.onCenterTap(),
        onExternalLink: (url) => optionsRef.current.onExternalLink(url),
        onKeyDown: (event) => optionsRef.current.onKeyDown(event),
        onSelection: (selected) => current && optionsRef.current.onSelection(selected),
        onHighlight: (id) => optionsRef.current.onHighlight(id),
      });
      engineRef.current = engine;
      optionsRef.current.configure(engine);
      const start = chooseStart(state);
      await engine.start(start);
      if (!current) return;
      if (start.kind === 'device') {
        const web = chooseStart({ web: state.web, device: null });
        setDeviceStart({ percentage: start.percentage, device: start.device, web: web.kind === 'locator' ? web : null });
      }
      setStatus({ kind: 'ready' });
    }

    open().catch((error: unknown) => {
      if (current) setStatus(statusOfError(error));
    });

    return () => {
      current = false;
      engine?.destroy();
      engineRef.current = null;
    };
  }, [bookId, attempt, save]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  return { hostRef, engineRef, status, location, deviceStart, setDeviceStart, saveError, retry, flush };
}
