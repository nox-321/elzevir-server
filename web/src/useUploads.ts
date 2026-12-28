import { useCallback, useRef, useState } from 'react';
import { ApiError, api, formatError } from './api';
import { refusalReason, type UploadItem, type UploadState } from './uploads';

interface UseUploadsOptions {
  onUnauthorized: () => void;
  /** Appelé quand la file est vide, avec l'état final de tous les fichiers affichés. */
  onFinished: (items: readonly UploadItem[]) => void;
}

/** File d'envoi, un fichier à la fois. On peut ajouter des fichiers pendant un envoi. */
export function useUploads(options: UseUploadsOptions) {
  const [items, setItems] = useState<readonly UploadItem[]>([]);
  const [running, setRunning] = useState(false);
  const itemsRef = useRef(items);
  const queueRef = useRef<Array<{ id: number; file: File }>>([]);
  const runningRef = useRef(false);
  const nextIdRef = useRef(1);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const update = useCallback((next: readonly UploadItem[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  const setState = useCallback(
    (id: number, state: UploadState) => {
      update(itemsRef.current.map((item) => (item.id === id ? { ...item, state } : item)));
    },
    [update],
  );

  const processQueue = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    for (let entry = queueRef.current.shift(); entry; entry = queueRef.current.shift()) {
      const { id, file } = entry;
      const refusal = refusalReason(file.name, file.size);
      if (refusal !== null) {
        setState(id, { kind: 'error', message: refusal, bookId: null });
        continue;
      }
      setState(id, { kind: 'sending', fraction: 0 });
      try {
        const created = await api.uploadBook(file, (fraction) => setState(id, { kind: 'sending', fraction }));
        setState(id, { kind: 'done', bookId: created.id, duplicate: created.probable_duplicate });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          queueRef.current = [];
          runningRef.current = false;
          setRunning(false);
          optionsRef.current.onUnauthorized();
          return;
        }
        setState(id, {
          kind: 'error',
          message: formatError(err),
          bookId: err instanceof ApiError ? err.existingBookId : null,
        });
      }
    }
    runningRef.current = false;
    setRunning(false);
    optionsRef.current.onFinished(itemsRef.current);
  }, [setState]);

  const addFiles = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) return;
      const added = files.map((file) => ({ id: nextIdRef.current++, file }));
      queueRef.current.push(...added);
      update([
        ...itemsRef.current,
        ...added.map(({ id, file }): UploadItem => ({ id, fileName: file.name, state: { kind: 'waiting' } })),
      ]);
      void processQueue();
    },
    [processQueue, update],
  );

  /** Oublie les fichiers terminés ; sans effet pendant un envoi. */
  const clear = useCallback(() => {
    if (!runningRef.current) update([]);
  }, [update]);

  return { items, running, addFiles, clear };
}
