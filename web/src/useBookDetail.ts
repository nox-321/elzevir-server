import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { ApiError, api, formatError, type BookDetail } from './api';

interface BookDetailState {
  book: BookDetail | null;
  setBook: Dispatch<SetStateAction<BookDetail | null>>;
  error: string | null;
  reload: () => void;
}

export function useBookDetail(bookId: number, onUnauthorized: () => void): BookDetailState {
  const [book, setBook] = useState<BookDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setBook(null);
    setError(null);
    api.getBook(bookId).then(
      (detail) => {
        if (current) setBook(detail);
      },
      (err: unknown) => {
        if (!current) return;
        if (err instanceof ApiError && err.status === 401) onUnauthorized();
        else setError(formatError(err));
      },
    );
    return () => {
      current = false;
    };
  }, [bookId, attempt, onUnauthorized]);

  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  return { book, setBook, error, reload };
}
