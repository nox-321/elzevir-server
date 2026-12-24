import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ApiError, api, formatError, type Highlight, type HighlightList } from '../api';
import { HighlightItem } from '../components/HighlightItem';
import { DownloadIcon } from '../components/Icons';
import { formatAuthors } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { bookPath, highlightsPath } from '../routes';

interface HighlightsScreenProps {
  /** Livre dont on montre les citations ; `null` pour toutes. */
  bookId: number | null;
  onNavigate: (path: string) => void;
  onUnauthorized: () => void;
}

const SEARCH_DELAY_MS = 250;

export function HighlightsScreen({ bookId, onNavigate, onUnauthorized }: HighlightsScreenProps) {
  const t = useTranslate();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [list, setList] = useState<HighlightList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** Seule la dernière demande compte. */
  const requestRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = useCallback(
    async (previous: HighlightList | null) => {
      const request = ++requestRef.current;
      setLoading(true);
      setError(null);
      try {
        const next = await api.listHighlights({ book: bookId, q: query, offset: previous?.items.length ?? 0 });
        if (request !== requestRef.current) return;
        setList(previous ? { ...next, items: [...previous.items, ...next.items], books: [...previous.books, ...next.books] } : next);
      } catch (err) {
        if (request !== requestRef.current) return;
        if (err instanceof ApiError && err.status === 401) onUnauthorized();
        else setError(formatError(err));
      } finally {
        if (request === requestRef.current) setLoading(false);
      }
    },
    [bookId, query, onUnauthorized],
  );

  useEffect(() => {
    void load(null);
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  function follow(event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  const groups: Array<{ bookId: number; items: Highlight[] }> = [];
  for (const item of list?.items ?? []) {
    const last = groups.at(-1);
    if (last?.bookId === item.book_id) last.items.push(item);
    else groups.push({ bookId: item.book_id, items: [item] });
  }

  return (
    <div className="narrow-screen">
      <div className="screen-head">
        <h1>{t('highlights.title')}</h1>
        {list !== null && list.total > 0 && (
          <a className="btn" href={api.highlightsExportUrl({ book: bookId, q: query })} download>
            <DownloadIcon />
            {t('highlights.export')}
          </a>
        )}
      </div>

      {bookId !== null && list?.book && (
        <p className="highlights-scope">
          <span>{t('highlights.onlyBook', { title: list.book.title })}</span>
          <a href={highlightsPath(null)} onClick={(event) => follow(event, highlightsPath(null))}>
            {t('highlights.all')}
          </a>
        </p>
      )}

      <input
        type="search"
        aria-label={t('highlights.search')}
        placeholder={t('highlights.search')}
        maxLength={200}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {list === null ? (
        error ? (
          <button type="button" className="btn retry-btn" onClick={() => void load(null)}>
            {t('common.retry')}
          </button>
        ) : (
          <p className="muted">{t('highlights.loading')}</p>
        )
      ) : (
        <>
          {/* Le nombre est annoncé après chaque recherche ; à zéro, l'explication suffit. */}
          <p className="muted" role="status">
            {list.total > 0 ? t('highlights.count', { count: list.total }) : query ? t('highlights.noMatch') : null}
          </p>
          {list.total === 0 && !query && (
            <div className="card empty-state">
              <p>{t('highlights.empty')}</p>
            </div>
          )}
          {groups.map((group) => {
            const book = list.books.find(({ id }) => id === group.bookId);
            return (
              <section key={group.bookId} className="card highlights-book">
                <h2>
                  <a href={bookPath(group.bookId)} onClick={(event) => follow(event, bookPath(group.bookId))}>
                    {book?.title}
                  </a>
                </h2>
                {book && <p className="muted">{formatAuthors(book.authors)}</p>}
                <ul className="highlight-list">
                  {group.items.map((item) => (
                    <HighlightItem key={item.id} item={item} />
                  ))}
                </ul>
              </section>
            );
          })}
          {list.items.length < list.total && (
            <button type="button" className="btn" disabled={loading} onClick={() => void load(list)}>
              {t(loading ? 'highlights.loading' : 'highlights.more')}
            </button>
          )}
        </>
      )}
    </div>
  );
}
