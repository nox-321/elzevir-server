import { useCallback, useEffect, useState } from 'react';
import { api, formatError, type NewHighlight, type PlacedHighlight } from '../api';

const NONE: PlacedHighlight[] = [];

/** Surlignages du livre ouvert. Le livre se lit même s'ils ne se chargent pas. */
export function useHighlights(bookId: number, enabled: boolean) {
  const [items, setItems] = useState<PlacedHighlight[]>(NONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    api.bookHighlights(bookId).then(
      (found) => current && setItems(found),
      (err: unknown) => current && setError(formatError(err)),
    );
    return () => {
      current = false;
    };
  }, [bookId, enabled]);

  async function run<Result>(action: () => Promise<Result>): Promise<Result | null> {
    if (busy) return null;
    setBusy(true);
    setError(null);
    try {
      return await action();
    } catch (err) {
      setError(formatError(err));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function add(highlight: NewHighlight): Promise<PlacedHighlight | null> {
    return run(async () => {
      const added = await api.addHighlight(bookId, highlight);
      setItems(await api.bookHighlights(bookId).catch(() => [...items, added]));
      return added;
    });
  }

  const update = (id: string, values: { note: string | null; color?: string }) =>
    run(async () => {
      setItems(await api.updateHighlight(bookId, id, values));
      return true;
    });

  const remove = (id: string) =>
    run(async () => {
      setItems(await api.deleteHighlight(bookId, id));
      return true;
    });

  const dismissError = useCallback(() => setError(null), []);

  return { items, busy, error, add, update, remove, report: setError, dismissError };
}
