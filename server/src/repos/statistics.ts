import type { Db } from '../db.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { FINGERPRINTS } from './annotations.js';
import { LIBRARY } from './library.js';
import type { ProgressRepo } from './progress.js';

/** Jours de lecture conservés par compte, un par livre, par liseuse et par jour. */
export const MAX_READING_DAYS_PER_USER = 200_000;
/** Livres suivis par compte, un par liseuse et par empreinte. */
export const MAX_READING_BOOKS_PER_USER = 20_000;

export interface ReadingDay {
  /** `AAAA-MM-JJ`, à l'heure de la liseuse. */
  day: string;
  seconds: number;
  pages: number;
}

export interface ReadBook {
  /** Empreinte partielle, en minuscules. */
  book: string;
  state: string;
  days: ReadingDay[];
}

export interface BookTime {
  /** `null` : lectures dont le livre n'est pas (ou plus) dans la bibliothèque, réunies. */
  id: number | null;
  title: string | null;
  seconds: number;
  pages: number;
}

export interface Statistics {
  /** Années où il s'est passé quelque chose, la plus récente d'abord. */
  years: number[];
  year: number;
  /** Temps lu depuis le début, toutes années réunies. */
  total_seconds: number;
  days: ReadingDay[];
  /** Le plus lu d'abord. */
  books: BookTime[];
  /** Livres terminés dans l'année, le plus récent d'abord. */
  finished: Array<{ id: number; title: string; day: string }>;
}

const DAY_MS = 86_400_000;

/** Jour d'un instant, à l'heure du serveur. */
function localDay(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

/**
 * Temps de lecture mesuré par les liseuses. **Toutes** les méthodes exigent `userId` et filtrent dessus.
 *
 * Un livre lu le même jour sur deux liseuses compte pour la plus longue des deux durées, pas pour leur somme : KOReader sait
 * recopier ses statistiques d'une liseuse à l'autre, et une liseuse réinitialisée puis restaurée se présente comme une neuve.
 */
export class StatisticsRepo {
  constructor(
    private readonly db: Db,
    private readonly progress: ProgressRepo,
    private readonly limits = { days: MAX_READING_DAYS_PER_USER, books: MAX_READING_BOOKS_PER_USER },
  ) {}

  /** Empreinte → `state` du dernier envoi de cette liseuse. */
  states(userId: number, deviceId: string): Record<string, string> {
    const rows = this.db
      .prepare<[number, string], { partial_md5: string; state: string }>(
        'SELECT partial_md5, state FROM reading_sources WHERE user_id = ? AND device_id = ? ORDER BY partial_md5',
      )
      .all(userId, deviceId);
    return Object.fromEntries(rows.map((row) => [row.partial_md5, row.state]));
  }

  /**
   * Enregistre l'envoi d'une liseuse. Un jour déjà reçu est remplacé. Un jour absent de l'envoi est gardé s'il est hors de la
   * période envoyée (statistiques remises à zéro sur la liseuse) ; dedans, il n'existe plus, par exemple après un changement
   * de fuseau, et serait compté en double.
   */
  record(userId: number, deviceId: string, books: ReadBook[]): void {
    const run = this.db.transaction((): void => {
      const source = this.db.prepare<[number, string, string, string], { id: number }>(
        `INSERT INTO reading_sources (user_id, device_id, partial_md5, state) VALUES (?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET state = excluded.state RETURNING id`,
      );
      const add = this.db.prepare(
        `INSERT INTO reading_days (source_id, day, seconds, pages) VALUES (?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET seconds = excluded.seconds, pages = excluded.pages`,
      );
      const clear = this.db.prepare('DELETE FROM reading_days WHERE source_id = ? AND day BETWEEN ? AND ?');
      for (const { book, state, days } of books) {
        const id = source.get(userId, deviceId, book, state)?.id;
        const sorted = days.map(({ day }) => day).sort();
        if (sorted.length > 0) clear.run(id, sorted[0], sorted.at(-1));
        for (const { day, seconds, pages } of days) add.run(id, day, seconds, pages);
      }
      const total = this.db
        .prepare<[number], { books: number; days: number }>(
          `SELECT COUNT(DISTINCT s.id) AS books, COUNT(d.day) AS days
             FROM reading_sources s LEFT JOIN reading_days d ON d.source_id = s.id WHERE s.user_id = ?`,
        )
        .get(userId);
      if (total && (total.books > this.limits.books || total.days > this.limits.days)) {
        throw new HttpError(403, msg('statistics.quota', { max: this.limits.days }));
      }
    });
    run.immediate();
  }

  /** Statistiques d'une année ; à défaut, la plus récente qui en ait, sinon l'année en cours. */
  forYear(userId: number, requested?: number): Statistics {
    const rows = this.readings(userId);
    const lastDays = new Map<number, string[]>();
    for (const { id, day } of rows) if (id !== null) lastDays.set(id, [...(lastDays.get(id) ?? []), day]);
    const finished = this.finished(userId, lastDays);

    const years = [...new Set([...rows, ...finished].map(({ day }) => Number(day.slice(0, 4))))].sort((a, b) => b - a);
    const year = requested ?? years[0] ?? new Date().getFullYear();
    const inYear = ({ day }: { day: string }) => Number(day.slice(0, 4)) === year;

    const days = new Map<string, ReadingDay>();
    const books = new Map<number | null, BookTime>();
    for (const { id, title, day, seconds, pages } of rows.filter(inYear)) {
      const date = days.get(day) ?? { day, seconds: 0, pages: 0 };
      const book = books.get(id) ?? { id, title, seconds: 0, pages: 0 };
      for (const sum of [date, book]) {
        sum.seconds += seconds;
        sum.pages += pages;
      }
      days.set(day, date);
      books.set(id, book);
    }
    return {
      years,
      year,
      total_seconds: rows.reduce((sum, { seconds }) => sum + seconds, 0),
      days: [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1)),
      books: [...books.values()].sort((a, b) => b.seconds - a.seconds),
      finished: finished.filter(inYear),
    };
  }

  /** Lecture de chaque livre, jour par jour, versions du livre et liseuses réunies. */
  private readings(userId: number): Array<ReadingDay & { id: number | null; title: string | null }> {
    return this.db
      .prepare<{ userId: number }, ReadingDay & { id: number | null; title: string | null }>(
        `WITH fingerprints AS MATERIALIZED ${FINGERPRINTS},
              per_device AS (
                SELECT f.id, CASE WHEN f.id IS NULL THEN s.partial_md5 END AS unknown, s.device_id, d.day,
                       SUM(d.seconds) AS seconds, SUM(d.pages) AS pages
                  FROM reading_sources s JOIN reading_days d ON d.source_id = s.id
                  LEFT JOIN fingerprints f ON f.partial_md5 = s.partial_md5
                 WHERE s.user_id = @userId
                 GROUP BY f.id, unknown, s.device_id, d.day),
              per_day AS (
                SELECT id, unknown, day, MAX(seconds) AS seconds, MAX(pages) AS pages FROM per_device GROUP BY id, unknown, day)
         SELECT p.id, b.title, p.day, p.seconds, p.pages
           FROM per_day p LEFT JOIN ${LIBRARY} b ON b.id = p.id AND b.user_id = @userId
          ORDER BY p.day`,
      )
      .all({ userId });
  }

  /**
   * Livres terminés, avec leur jour de fin. L'instant enregistré par le serveur est ramené au jour de lecture voisin : c'est
   * celui de la liseuse. Pour un livre terminé avant que cet instant soit noté, le dernier jour de lecture, sinon la date de
   * la progression ; sans rien de tout cela, le livre n'est pas compté.
   */
  private finished(userId: number, readingDays: Map<number, string[]>): Statistics['finished'] {
    const rows = this.db
      .prepare<[number], { id: number; title: string; finished_at: number | null }>(
        `SELECT b.id, b.title, e.finished_at FROM ${LIBRARY} b JOIN library_entries e ON e.id = b.id
          WHERE b.user_id = ? AND b.deleted_at IS NULL AND (b.status = 'read' OR (b.status = 'archived' AND e.finished_at IS NOT NULL))`,
      )
      .all(userId);
    const undated = this.progressDates(userId, rows.filter((row) => row.finished_at === null && !readingDays.has(row.id)).map(({ id }) => id));
    const finished: Statistics['finished'] = [];
    for (const { id, title, finished_at: finishedAt } of rows) {
      const days = readingDays.get(id) ?? [];
      const instant = finishedAt ?? undated.get(id);
      let day = days.at(-1);
      if (finishedAt !== null || day === undefined) {
        if (instant === undefined) continue;
        const own = localDay(instant);
        const near = (other: string) => Math.abs(Date.parse(other) - Date.parse(own)) <= DAY_MS;
        day = days.filter(near).at(-1) ?? own;
      }
      finished.push({ id, title, day });
    }
    return finished.sort((a, b) => (a.day === b.day ? b.id - a.id : a.day < b.day ? 1 : -1));
  }

  private progressDates(userId: number, bookIds: number[]): Map<number, number> {
    const dates = new Map<number, number>();
    // `mapByBookIds` pose plusieurs paramètres par livre : rester loin de la limite de SQLite.
    for (let start = 0; start < bookIds.length; start += 1_000) {
      for (const [id, { updated_at }] of this.progress.mapByBookIds(userId, bookIds.slice(start, start + 1_000))) dates.set(id, updated_at);
    }
    return dates;
  }
}
