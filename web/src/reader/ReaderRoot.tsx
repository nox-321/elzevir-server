import { useEffect, useState } from 'react';
import { api, type BookDetail } from '../api';
import { setLanguageChoice, t as translate } from '../i18n/language';
import { useTranslate } from '../i18n/useTranslate';
import { openAccount, syncPositions } from '../offline/books';
import { bookPath } from '../routes';
import { ComicReader } from './ComicReader';
import { ReaderApp } from './ReaderApp';
import { ReaderStatusView, ReaderTopBar } from './ReaderFrame';
import { BookError, statusOfError, type ReaderStatus } from './status';

/** Lit la fiche du livre, puis ouvre le lecteur de son format. */
export function ReaderRoot({ bookId }: { bookId: number | null }) {
  const t = useTranslate();
  const [book, setBook] = useState<BookDetail | null>(null);
  const [status, setStatus] = useState<ReaderStatus>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    async function load(): Promise<void> {
      if (bookId === null) throw new BookError(translate('reader.bookNotFound'));
      // La langue du compte est connue avant le premier message ; un échec est signalé par les autres requêtes.
      const account = api.me().then(
        async ({ id, language }) => {
          setLanguageChoice(language);
          await openAccount(id);
          // Une position prise hors ligne part d'abord : le serveur dira si une liseuse est allée plus loin depuis.
          await syncPositions();
        },
        () => undefined,
      );
      const loaded = await api.getBook(bookId).finally(() => account);
      if (current) setBook(loaded);
    }
    setStatus({ kind: 'loading' });
    load().catch((error: unknown) => {
      if (current) setStatus(statusOfError(error));
    });
    return () => {
      current = false;
    };
  }, [bookId, attempt]);

  useEffect(() => {
    document.title = book ? `${book.title} — Elzevir` : t('page.reader');
  }, [book, t]);

  if (book) return book.format === 'cbz' ? <ComicReader book={book} /> : <ReaderApp book={book} />;
  const detailPath = bookId === null ? '/' : bookPath(bookId);
  return (
    <div className="reader">
      <ReaderStatusView status={status} detailPath={detailPath} onRetry={() => setAttempt((count) => count + 1)} />
      <ReaderTopBar title="" detailPath={detailPath} />
    </div>
  );
}
