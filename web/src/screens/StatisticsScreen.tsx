import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { ApiError, api, formatError, type BookTime, type Statistics } from '../api';
import { ChevronIcon } from '../components/Icons';
import { ReadingGoal } from '../components/ReadingGoal';
import { ReadingCalendar } from '../components/ReadingCalendar';
import { capitalize, formatDeviceDay, formatDuration, formatMonth, formatNumber } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { bookPath } from '../routes';

interface StatisticsScreenProps {
  onNavigate: (path: string) => void;
  onUnauthorized: () => void;
}

/** Livres ou auteurs montrés avant « Tout afficher ». */
const SHOWN = 10;

export function StatisticsScreen({ onNavigate, onUnauthorized }: StatisticsScreenProps) {
  const t = useTranslate();
  const [stats, setStats] = useState<Statistics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [allBooks, setAllBooks] = useState(false);
  const [allAuthors, setAllAuthors] = useState(false);
  const requestRef = useRef(0);

  const load = useCallback(
    async (year?: number) => {
      const request = ++requestRef.current;
      setLoading(true);
      setError(null);
      try {
        const next = await api.getStatistics(year);
        if (request !== requestRef.current) return;
        setStats(next);
        setAllBooks(false);
        setAllAuthors(false);
      } catch (err) {
        if (request !== requestRef.current) return;
        if (err instanceof ApiError && err.status === 401) onUnauthorized();
        else setError(formatError(err));
      } finally {
        if (request === requestRef.current) setLoading(false);
      }
    },
    [onUnauthorized],
  );

  useEffect(() => {
    void load();
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  function follow(event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  const errorMessage = error && (
    <p className="form-error" role="alert">
      {error}
    </p>
  );

  if (!stats) {
    return (
      <div className="stats-screen">
        <h1>{t('stats.title')}</h1>
        {errorMessage || <p className="muted">{t('stats.loading')}</p>}
        {error && (
          <button type="button" className="btn retry-btn" onClick={() => void load()}>
            {t('common.retry')}
          </button>
        )}
      </div>
    );
  }

  const goal = (
    <ReadingGoal
      key={stats.year}
      year={stats.year}
      goal={stats.goal}
      finished={stats.finished.length}
      onChange={(next) => setStats((prev) => prev && { ...prev, goal: next })}
      onUnauthorized={onUnauthorized}
    />
  );

  // Rien de lu, aucune autre année : l'objectif peut déjà être fixé.
  if (stats.years.length === 1 && stats.total_seconds === 0 && stats.finished.length === 0) {
    return (
      <div className="stats-screen">
        <h1>{t('stats.title')}</h1>
        <div className="card empty-state">
          <p>{t('stats.empty')}</p>
        </div>
        {goal}
      </div>
    );
  }

  const seconds = stats.days.reduce((sum, day) => sum + day.seconds, 0);
  const pages = stats.days.reduce((sum, day) => sum + day.pages, 0);
  const longest = Math.max(1, ...stats.books.map((book) => book.seconds));
  const books = allBooks ? stats.books : stats.books.slice(0, SHOWN);
  const authors = allAuthors ? stats.authors : stats.authors.slice(0, SHOWN);
  const today = new Date();
  const months = stats.months.filter(({ month }) => stats.year !== today.getFullYear() || month <= today.getMonth() + 1);
  const longestMonth = Math.max(1, ...stats.months.map((month) => month.seconds));
  /** Nombre de livres terminés et temps lu ; ce qui est nul n'est pas écrit. */
  const summary = (finished: number, time: number, read = 0) =>
    [
      finished > 0 && t('stats.finishedCount', { count: finished }),
      time > 0 && formatDuration(time),
      read > 0 && t('stats.pages', { count: read }),
    ]
      .filter(Boolean)
      .join(' · ');
  const bookTitle = (book: BookTime) =>
    book.id === null ? (
      <span>{t('stats.otherBooks')}</span>
    ) : (
      <a href={bookPath(book.id)} onClick={(event) => follow(event, bookPath(book.id ?? 0))}>
        {book.title}
      </a>
    );

  return (
    <div className="stats-screen" aria-busy={loading}>
      <div className="screen-head">
        <h1>{t('stats.title')}</h1>
        <div className="select-btn">
          <select aria-label={t('stats.year')} value={stats.year} onChange={(event) => void load(Number(event.target.value))}>
            {stats.years.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
          <ChevronIcon />
        </div>
      </div>
      {errorMessage}

      <dl className="stats-tiles">
        <div className="card">
          <dt>{t('stats.time')}</dt>
          <dd>{formatDuration(seconds)}</dd>
          <dd className="stats-tile-note">{t('stats.sinceStart', { time: formatDuration(stats.total_seconds) })}</dd>
        </div>
        <div className="card">
          <dt>{t('stats.days')}</dt>
          <dd>{formatNumber(stats.days.length)}</dd>
          {stats.days.length > 0 && (
            <dd className="stats-tile-note">{t('stats.perDay', { time: formatDuration(seconds / stats.days.length) })}</dd>
          )}
        </div>
        <div className="card">
          <dt>{t('stats.pagesRead')}</dt>
          <dd>{formatNumber(pages)}</dd>
        </div>
        <div className="card">
          <dt>{t('stats.finished')}</dt>
          <dd>{formatNumber(stats.finished.length)}</dd>
        </div>
      </dl>

      {goal}

      <section className="card stats-card">
        <h2>{t('stats.calendar')}</h2>
        <ReadingCalendar year={stats.year} days={stats.days} />
        {stats.days.length > 0 && (
          <details className="stats-table">
            <summary>
              {t('stats.table')}
              <ChevronIcon />
            </summary>
            <div>
              <table>
                <thead>
                  <tr>
                    <th scope="col">{t('stats.table.day')}</th>
                    <th scope="col">{t('stats.table.time')}</th>
                    <th scope="col">{t('stats.table.pages')}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...stats.days].reverse().map((day) => (
                    <tr key={day.day}>
                      <th scope="row">{formatDeviceDay(day.day)}</th>
                      <td>{formatDuration(day.seconds)}</td>
                      <td>{formatNumber(day.pages)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </section>

      <div className="stats-columns">
        <section className="card stats-card">
          <h2>{t('stats.months')}</h2>
          <ul className="stats-books stats-months">
            {months.map(({ month, finished, seconds: time, pages: read }) => (
              <li key={month}>
                <span>{capitalize(formatMonth(month))}</span>
                <span className="stats-book-time">{summary(finished, time, read) || <span className="muted">{t('stats.noReading')}</span>}</span>
                {time > 0 && (
                  <span className="stats-bar" aria-hidden="true">
                    <span style={{ width: `${(time / longestMonth) * 100}%` }} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className="card stats-card">
          <h2>{t('stats.authors')}</h2>
          {stats.authors.length === 0 && <p className="muted">{t('stats.noBooks')}</p>}
          <ul className="stats-finished">
            {authors.map(({ name, finished, seconds: time }) => (
              <li key={name}>
                <bdi>{name}</bdi>
                <span>{summary(finished, time)}</span>
              </li>
            ))}
          </ul>
          {authors.length < stats.authors.length && (
            <button type="button" className="btn" onClick={() => setAllAuthors(true)}>
              {t('stats.allAuthors', { count: stats.authors.length })}
            </button>
          )}
        </section>

        <section className="card stats-card">
          <h2>{t('stats.books')}</h2>
          {stats.books.length === 0 && <p className="muted">{t('stats.noBooks')}</p>}
          <ul className="stats-books">
            {books.map((book) => (
              <li key={book.id ?? 'other'} data-other={book.id === null || undefined}>
                <span className="stats-book-title">{bookTitle(book)}</span>
                <span className="stats-book-time">{formatDuration(book.seconds)}</span>
                <span className="stats-bar" aria-hidden="true">
                  <span style={{ width: `${(book.seconds / longest) * 100}%` }} />
                </span>
              </li>
            ))}
          </ul>
          {books.length < stats.books.length && (
            <button type="button" className="btn" onClick={() => setAllBooks(true)}>
              {t('stats.allBooks', { count: stats.books.length })}
            </button>
          )}
        </section>

        <section className="card stats-card">
          <h2>{t('stats.finishedIn', { year: stats.year })}</h2>
          {stats.finished.length === 0 && <p className="muted">{t('stats.noFinished')}</p>}
          <ul className="stats-finished">
            {stats.finished.map((book) => (
              <li key={book.id}>
                <a href={bookPath(book.id)} onClick={(event) => follow(event, bookPath(book.id))}>
                  {book.title}
                </a>
                <span>{formatDeviceDay(book.day)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <p className="muted">{t('stats.source')}</p>
    </div>
  );
}
