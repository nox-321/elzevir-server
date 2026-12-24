import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, formatError, type Role, type TrashBook } from '../api';
import { BookCover } from '../components/BookCover';
import { ConfirmActions } from '../components/ConfirmActions';
import { RestoreIcon } from '../components/Icons';
import type { Notify } from '../components/Notice';
import { focusById } from '../focus';
import { formatAuthors, formatBookCount, formatSqlDate } from '../format';
import { useTranslate } from '../i18n/useTranslate';

interface TrashScreenProps {
  role: Role;
  notify: Notify;
  onUnauthorized: () => void;
}

export function TrashScreen({ role, notify, onUnauthorized }: TrashScreenProps) {
  const t = useTranslate();
  const [items, setItems] = useState<TrashBook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Suppression définitive à confirmer : un livre, ou tous les livres échus. */
  const [confirming, setConfirming] = useState<number | 'expired' | null>(null);
  const [busy, setBusy] = useState(false);

  const handleError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    },
    [onUnauthorized],
  );

  const loadTrash = useCallback(async () => {
    setError(null);
    try {
      setItems(await api.listTrash());
    } catch (err) {
      handleError(err);
    }
  }, [handleError]);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  function cancelConfirm() {
    if (confirming === null) return;
    setConfirming(null);
    focusById(`trash-purge-${confirming}`);
  }

  function removeItem(book: TrashBook, message: string) {
    setItems((prev) => prev && prev.filter((item) => item.id !== book.id));
    setConfirming(null);
    notify('info', message);
    focusById('trash-title');
  }

  function handleRestore(book: TrashBook) {
    void run(async () => {
      await api.restoreBook(book.id);
      removeItem(book, t('trash.restored', { title: book.title }));
    });
  }

  function handlePurge(book: TrashBook) {
    void run(async () => {
      await api.purgeTrashBook(book.id);
      removeItem(book, t('trash.deleted', { title: book.title }));
    });
  }

  function handlePurgeExpired() {
    void run(async () => {
      const { purged } = await api.purgeExpiredTrash();
      setConfirming(null);
      notify('info', purged === 0 ? t('trash.nothingToPurge') : t('trash.purged', { count: purged }));
      focusById('trash-title');
      await loadTrash();
    });
  }

  return (
    <div className="narrow-screen">
      <header className="trash-head">
        <h1 id="trash-title" tabIndex={-1}>
          {t('trash.title')}
        </h1>
        {items !== null && items.length > 0 && <span className="muted">{formatBookCount(items.length)}</span>}
      </header>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {items === null ? (
        error ? (
          <button type="button" className="btn retry-btn" onClick={() => void loadTrash()}>
            {t('common.retry')}
          </button>
        ) : (
          <p className="muted">{t('trash.loading')}</p>
        )
      ) : items.length === 0 ? (
        <div className="card empty-state">
          <p>{t('trash.empty')}</p>
        </div>
      ) : (
        <>
          <ul className="card-list">
            {items.map((book) => {
              const authors = formatAuthors(book.authors);
              return (
                <li key={book.id} className="card trash-item">
                  <div className="trash-book">
                    <div className="trash-cover">
                      {/* Le serveur ne donne pas la couverture d'un livre supprimé. */}
                      <BookCover src={null} title={book.title} authors={authors} format={book.format} compact />
                    </div>
                    <div className="trash-text">
                      <p className="trash-title">{book.title}</p>
                      <p className="muted">{authors}</p>
                      <p className="trash-dates">{t('trash.deletedAt', { date: formatSqlDate(book.deleted_at, 'long') })}</p>
                      <p className="trash-dates">{t('trash.purgeAt', { date: formatSqlDate(book.purge_at, 'long') })}</p>
                    </div>
                  </div>

                  {confirming === book.id ? (
                    <ConfirmActions
                      confirmLabel={t('trash.confirmDelete')}
                      busyLabel={t('common.deleting')}
                      busy={busy}
                      onCancel={cancelConfirm}
                      onConfirm={() => handlePurge(book)}
                    />
                  ) : (
                    <div className="trash-actions">
                      <button
                        type="button"
                        className="btn"
                        aria-label={t('trash.restoreNamed', { title: book.title })}
                        onClick={() => handleRestore(book)}
                      >
                        <RestoreIcon size={18} />
                        {t('trash.restore')}
                      </button>
                      {role === 'admin' && (
                        <button
                          type="button"
                          id={`trash-purge-${book.id}`}
                          className="btn"
                          aria-label={t('trash.deleteNamed', { title: book.title })}
                          onClick={() => setConfirming(book.id)}
                        >
                          {t('trash.delete')}
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {role === 'admin' &&
            (confirming === 'expired' ? (
              <ConfirmActions
                question={t('trash.purgeQuestion')}
                confirmLabel={t('trash.confirmPurge')}
                busyLabel={t('trash.purging')}
                busy={busy}
                onCancel={cancelConfirm}
                onConfirm={handlePurgeExpired}
              />
            ) : (
              <button
                type="button"
                id="trash-purge-expired"
                className="btn trash-purge"
                onClick={() => setConfirming('expired')}
              >
                {t('trash.purge')}
              </button>
            ))}
        </>
      )}
    </div>
  );
}
