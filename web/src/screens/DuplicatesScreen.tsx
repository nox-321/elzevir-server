import { useCallback, useEffect, useId, useState, type MouseEvent } from 'react';
import { ApiError, api, formatError, type DuplicateBook, type DuplicateGroup } from '../api';
import { BookCover } from '../components/BookCover';
import { ConfirmActions } from '../components/ConfirmActions';
import type { Notify } from '../components/Notice';
import { becomesShared, booksToRemove, isDoubtful, suggestedKeep } from '../duplicates';
import { focusById } from '../focus';
import { formatAuthors, formatDuration, formatFileSize, formatSeries, formatSqlDate, formatStatus } from '../format';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { bookPath } from '../routes';
import { givenTo, isReceived } from '../sharing';

interface DuplicatesScreenProps {
  onNavigate: (path: string) => void;
  notify: Notify;
  onUnauthorized: () => void;
}

/** Livres qui semblent être le même. Rien n'est fusionné sans que l'on ait choisi le livre à garder. */
export function DuplicatesScreen({ onNavigate, notify, onUnauthorized }: DuplicatesScreenProps) {
  const t = useTranslate();
  const language = useLanguage();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setGroups(await api.listDuplicates());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
  }, [onUnauthorized]);

  // Relue si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    setError(null);
    void load();
  }, [load, language]);

  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      notify('info', done);
      focusById('duplicates-title');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatError(err));
      window.scrollTo(0, 0);
    } finally {
      setBusy(false);
    }
    // Même après un refus : la liste affichée n'est peut-être plus à jour.
    await load();
  }

  return (
    <div className="narrow-screen">
      <h1 id="duplicates-title" tabIndex={-1}>
        {t('duplicates.title')}
      </h1>
      <p className="muted">{t('duplicates.intro')}</p>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {groups === null ? (
        error ? (
          <button
            type="button"
            className="btn retry-btn"
            onClick={() => {
              setError(null);
              void load();
            }}
          >
            {t('common.retry')}
          </button>
        ) : (
          <p className="muted">{t('duplicates.loading')}</p>
        )
      ) : groups.length === 0 ? (
        <div className="card empty-state">
          <p>{t('duplicates.empty')}</p>
        </div>
      ) : (
        groups.map((group) => (
          <DuplicateCard
            key={group.books.map(({ id }) => id).join(' ')}
            group={group}
            busy={busy}
            onNavigate={onNavigate}
            onMerge={(keep, removed) =>
              void run(
                () =>
                  api.mergeDuplicates(
                    keep.id,
                    removed.map(({ id }) => id),
                  ),
                t('duplicates.merged', { title: keep.title }),
              )
            }
            onDismiss={(books) =>
              void run(() => api.dismissDuplicates(books.map(({ id }) => id)), t('duplicates.dismissed'))
            }
          />
        ))
      )}
    </div>
  );
}

interface DuplicateCardProps {
  group: DuplicateGroup;
  busy: boolean;
  onNavigate: (path: string) => void;
  onMerge: (keep: DuplicateBook, removed: DuplicateBook[]) => void;
  onDismiss: (books: DuplicateBook[]) => void;
}

function DuplicateCard({ group: { books, reasons }, busy, onNavigate, onMerge, onDismiss }: DuplicateCardProps) {
  const t = useTranslate();
  const id = useId();
  const [keep, setKeep] = useState(() => suggestedKeep(books));
  /** Cases que l'on a changées ; les autres suivent `booksToRemove`. */
  const [choices, setChoices] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [asked, setAsked] = useState(false);
  const kept = books.find((book) => book.id === keep);
  const removed = booksToRemove(books, keep, choices);
  const title = kept?.title ?? books[0]?.title ?? '';
  // À partir de trois, l'un d'eux peut être un autre livre.
  const selectable = books.length > 2;
  const dismissed = books.filter((book) => choices.get(book.id) !== false);

  function choose(book: DuplicateBook, included: boolean) {
    setAsked(false);
    setChoices((prev) => {
      const next = new Map(prev).set(book.id, included);
      // Revenue à son état de départ, la case n'est plus un choix.
      if (included !== isDoubtful(book, kept)) next.delete(book.id);
      return next;
    });
  }

  /** Ce que l'on avait laissé de côté le reste ; ce que l'on avait coché l'était pour un autre livre à garder. */
  function changeKeep(bookId: number) {
    setAsked(false);
    setKeep(bookId);
    setChoices((prev) => new Map([...prev].filter(([, included]) => !included)));
  }

  return (
    <section className="card corrections-book" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      <p className="muted">{reasons.map((reason) => t(`duplicates.reason.${reason}`)).join(' · ')}</p>
      <fieldset className="duplicate-books" disabled={busy}>
        <legend>{t('duplicates.choose')}</legend>
        {books.map((book) => (
          <div key={book.id} className={`duplicate-book${book.id === keep ? ' duplicate-book--kept' : ''}`}>
            <label className="duplicate-choice">
              <input
                type="radio"
                name={`${id}-keep`}
                checked={book.id === keep}
                onChange={() => changeKeep(book.id)}
              />
              <span className="duplicate-cover">
                <BookCover src={book.has_cover ? api.coverUrl(book) : null} title={book.title} authors="" format={book.format} compact lazy />
              </span>
              <DuplicateDetails book={book} />
            </label>
            <div className="duplicate-options">
              <BookLink book={book} onNavigate={onNavigate} />
              {(selectable || isDoubtful(book, kept)) && book.id !== keep && book.can_remove && (
                <label className="duplicate-include">
                  <input type="checkbox" checked={removed.includes(book)} onChange={(event) => choose(book, event.target.checked)} />
                  {t('duplicates.include')}
                </label>
              )}
            </div>
            {isDoubtful(book, kept) && <p className="duplicate-doubt">{t('duplicates.doubtful')}</p>}
            {!book.can_remove && <p className="muted">{t(book.can_delete ? 'duplicates.sharedElsewhere' : 'duplicates.received')}</p>}
          </div>
        ))}
      </fieldset>

      {asked && kept ? (
        <ConfirmActions
          question={t('duplicates.question', { count: removed.length, title: kept.title })}
          detail={[
            t('duplicates.detail'),
            isReceived(kept) && t('duplicates.keepsReceived'),
            becomesShared(books, keep, removed) && t('duplicates.becomesShared'),
          ]
            .filter(Boolean)
            .join(' ')}
          confirmLabel={t('duplicates.merge')}
          busyLabel={t('duplicates.merging')}
          busy={busy}
          onCancel={() => {
            setAsked(false);
            focusById(`${id}-merge`);
          }}
          onConfirm={() => onMerge(kept, removed)}
        />
      ) : (
        <div className="corrections-actions">
          <button type="button" id={`${id}-merge`} className="btn btn-primary" disabled={busy || !kept || removed.length === 0} onClick={() => setAsked(true)}>
            {t('duplicates.merge')}
          </button>
          <button
            type="button"
            className="btn"
            aria-label={t('duplicates.dismissNamed', { title })}
            disabled={busy || dismissed.length < 2}
            onClick={() => onDismiss(dismissed)}
          >
            {t('duplicates.dismiss')}
          </button>
        </div>
      )}
    </section>
  );
}

function BookLink({ book, onNavigate }: { book: DuplicateBook; onNavigate: (path: string) => void }) {
  const t = useTranslate();
  const path = bookPath(book.id);
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }
  return (
    <a className="btn-link" href={path} aria-label={t('book.openNamed', { title: book.title })} onClick={follow}>
      {t('duplicates.open')}
    </a>
  );
}

/** Ce qui distingue deux fiches du même livre ; ce qui manque n'est pas écrit. */
function DuplicateDetails({ book }: { book: DuplicateBook }) {
  const t = useTranslate();
  const history = [
    formatStatus(book.status, book.progress),
    book.reading_seconds > 0 && t('duplicates.time', { time: formatDuration(book.reading_seconds) }),
    book.highlights > 0 && t('duplicates.highlights', { count: book.highlights }),
    book.rating !== null && t('review.stars', { count: book.rating }),
    book.on_device && t('device.onDevice'),
  ].filter(Boolean);
  const file = [t(`format.${book.format}`), formatFileSize(book.file_size), t('duplicates.added', { date: formatSqlDate(book.added_at, 'numeric') })];
  return (
    <span className="duplicate-text">
      <span className="duplicate-title">{book.title}</span>
      <span>{[formatAuthors(book.authors), formatSeries(book), book.publisher].filter(Boolean).join(' · ')}</span>
      <span>{history.join(' · ')}</span>
      <span className="muted">{file.join(' · ')}</span>
      {book.shelves.length > 0 && <span className="muted">{book.shelves.map(({ name }) => name).join(', ')}</span>}
      {book.shared && <span className="muted">{givenTo(book)}</span>}
    </span>
  );
}
