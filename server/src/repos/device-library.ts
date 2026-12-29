import type { Db } from '../db.js';
import type { BookFormat } from '../formats.js';
import { foldText } from '../lib/fold.js';
import { toBookRecord, type BookRecord, type BookRow, type SeriesSummary } from './books.js';
import { LIBRARY, PRESENT, presentOn } from './library.js';
import { SHELF_ORDER, SHELVED } from './shelved.js';
import { cancelSend, offeredTo, queueSend, type DeviceView } from './sends.js';

export const LIBRARY_SORTS = ['added', 'title', 'series'] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

export interface BrowseFilters {
  q?: string | undefined;
  series?: string | undefined;
  shelf?: number | undefined;
  format?: BookFormat | undefined;
  sort?: LibrarySort | undefined;
  page: number;
  perPage: number;
}

export interface BrowsedBook extends BookRecord {
  /** Attend cette liseuse. */
  requested: boolean;
  on_device: boolean;
}

const BY_TITLE = 'fold(b.sort_title), b.sort_title, b.id';
const BY_NUMBER = `b.series_index IS NULL, b.series_index, ${BY_TITLE}`;
const ORDERS: Record<LibrarySort, string> = {
  added: 'b.added_at DESC, b.id DESC',
  title: BY_TITLE,
  series: `TRIM(COALESCE(b.series, '')) = '', fold(b.series), b.series, ${BY_NUMBER}`,
};

/**
 * Toute la bibliothèque d'un compte, vue d'une liseuse (`/device/library`). **Toutes** les méthodes exigent `userId` et passent par
 * `LIBRARY`. `view` : liseuse qui demande.
 */
export class DeviceLibraryRepo {
  constructor(private readonly db: Db) {}

  /** `undefined` si l'étagère n'est pas à ce compte. */
  browse(userId: number, view: DeviceView, { q, series, shelf, format, sort, page, perPage }: BrowseFilters): { total: number; items: BrowsedBook[] } | undefined {
    if (shelf !== undefined && !this.db.prepare('SELECT 1 FROM shelves WHERE id = ? AND user_id = ?').get(shelf, userId)) return undefined;
    const words = foldText(q ?? '').split(' ').filter(Boolean);
    const params = { userId, shelf: shelf ?? null, series: series ?? null, format: format ?? null, words: JSON.stringify(words), limit: perPage, offset: (page - 1) * perPage };
    const from = `FROM ${LIBRARY} b ${shelf === undefined ? '' : `JOIN ${SHELVED} sb ON sb.book_id = b.book_id AND sb.shelf_id = @shelf`}
      WHERE b.user_id = @userId AND b.deleted_at IS NULL
        AND (@series IS NULL OR b.series = @series) AND (@format IS NULL OR b.format = @format)
        AND NOT EXISTS (SELECT 1 FROM json_each(@words) w
              WHERE instr(fold(b.title || ' ' || COALESCE(b.series, '') || ' ' || (SELECT COALESCE(group_concat(json_extract(a.value, '$.name'), ' '), '') FROM json_each(b.authors_json) a)
                || ' ' || COALESCE((SELECT group_concat(t.value, ' ') FROM json_each(b.tags_json) t), '')), w.value) = 0)`;
    const { total } = this.db.prepare<typeof params, { total: number }>(`SELECT COUNT(*) AS total ${from}`).get(params)!;
    const order = series !== undefined ? BY_NUMBER : sort ? ORDERS[sort] : shelf !== undefined ? SHELF_ORDER : ORDERS.added;
    const rows = this.db
      .prepare<typeof params, BookRow & { requested: number; on_device: number }>(
        `WITH found AS MATERIALIZED (SELECT b.*, ROW_NUMBER() OVER (ORDER BY ${order}) AS rank ${from} ORDER BY rank LIMIT @limit OFFSET @offset)
         SELECT b.*, ${offeredTo(view, 'b.')} AS requested, ${view === null ? PRESENT : presentOn(String(view))} AS on_device FROM found b ORDER BY rank`,
      )
      .all(params);
    return { total, items: rows.map((row) => ({ ...toBookRecord(row), requested: row.requested === 1, on_device: row.on_device === 1 })) };
  }

  series(userId: number): SeriesSummary[] {
    return this.db
      .prepare<[number], SeriesSummary>(
        `SELECT series, COUNT(*) AS count FROM ${LIBRARY} WHERE user_id = ? AND deleted_at IS NULL AND TRIM(COALESCE(series, '')) != ''
          GROUP BY series ORDER BY fold(series), series`,
      )
      .all(userId);
  }

  /**
   * Demande faite depuis la liseuse : le livre l'attend, elle seule. Avec le mot de passe du compte, on ne sait pas laquelle c'est : il
   * attend celles que l'on ne reconnaît pas, jamais celles qui sont associées. `false` si le livre n'est pas visible.
   */
  request(userId: number, entryId: number, view: DeviceView, now = Date.now()): boolean {
    const run = this.db.transaction((): boolean => {
      if (view !== null) return queueSend(this.db, userId, entryId, [view], now);
      if (!this.db.prepare('SELECT 1 FROM device_tokens WHERE user_id = ?').get(userId)) return queueSend(this.db, userId, entryId, null, now);
      const offered = this.isOffered(userId, entryId, view);
      if (offered === false) this.db.prepare('UPDATE library_entries SET open_since = ? WHERE id = ?').run(now, entryId);
      return offered !== undefined;
    });
    return run.immediate();
  }

  /** Annule ce que cette liseuse attend ; les autres gardent leur envoi. `false` si le livre n'est pas visible. */
  withdraw(userId: number, entryId: number, view: DeviceView): boolean {
    const run = this.db.transaction((): boolean => {
      const offered = this.isOffered(userId, entryId, view);
      if (!offered) return offered !== undefined;
      const targeted = this.db.prepare('SELECT 1 FROM book_send_targets WHERE entry_id = ? AND queued_at IS NOT NULL').get(entryId);
      if (view === null && targeted) this.db.prepare('UPDATE library_entries SET open_since = NULL WHERE id = ?').run(entryId);
      else if (targeted) cancelSend(this.db, userId, entryId, view === null ? null : [view]);
      // Le livre va à la première liseuse servie : l'attente n'a pas de destinataire, elle disparaît entière.
      else cancelSend(this.db, userId, entryId, null);
      return true;
    });
    return run.immediate();
  }

  private isOffered(userId: number, entryId: number, view: DeviceView): boolean | undefined {
    const row = this.db
      .prepare<[number, number], { offered: number }>(
        `SELECT ${offeredTo(view, 'b.')} AS offered FROM ${LIBRARY} b WHERE b.id = ? AND b.user_id = ? AND b.deleted_at IS NULL`,
      )
      .get(entryId, userId);
    return row && row.offered === 1;
  }
}
