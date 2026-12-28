import type { Db } from '../db.js';
import type { BookFormat } from '../formats.js';
import { toBookRecord, type BookFields, type BookRow } from './books.js';
import { LIBRARY } from './library.js';

/** `interrupted` : arrêt du serveur pendant le marquage. `space` : disque presque plein. */
export type MarkingState = 'running' | 'stopped' | 'interrupted' | 'space' | 'error' | 'done';

/** Livre laissé intact. Impossible à modifier : le sera toujours. En échec : à réessayer. */
export const MARKING_REASONS = {
  damaged: 'unmodifiable',
  format: 'unmodifiable',
  archive: 'unmodifiable',
  comicInfo: 'unmodifiable',
  changed: 'failed',
  missing: 'failed',
  error: 'failed',
} as const;
export type MarkingReason = keyof typeof MARKING_REASONS;

export interface MarkingRun {
  state: MarkingState;
  /** Epoch en secondes. */
  started_at: number;
  finished_at: number | null;
}

export interface MarkingCounts {
  total: number;
  marked: number;
  unmodifiable: number;
  failed: number;
}

export interface MarkingIssue {
  /** Entrée de bibliothèque de l'administrateur qui demande. */
  id: number;
  title: string;
  reason: MarkingReason;
}

/** Livre à marquer, tous comptes confondus. */
export interface MarkTarget extends BookFields {
  book_id: number;
  file_path: string;
  file_hash_md5: string;
  file_size: number;
  format: BookFormat;
  details_in_file: boolean;
}

/** Avancement de « Marquer la bibliothèque ». Couvre tous les comptes, corbeille comprise : réservé aux administrateurs. */
export class MarkingRepo {
  constructor(private readonly db: Db) {}

  run(): MarkingRun | null {
    return this.db.prepare<[], MarkingRun>('SELECT state, started_at, finished_at FROM library_marking').get() ?? null;
  }

  /** `fresh` : nouveau lancement, qui réessaie tout ce qui ne porte pas l'identifiant. */
  begin(now: number, fresh: boolean): void {
    this.db.transaction(() => {
      if (fresh) this.db.prepare('DELETE FROM marking_issues').run();
      this.db.prepare("INSERT OR REPLACE INTO library_marking (id, state, started_at) VALUES (1, 'running', ?)").run(now);
    })();
  }

  finish(state: MarkingState, now: number): void {
    this.db.prepare('UPDATE library_marking SET state = ?, finished_at = ?').run(state, now);
  }

  /** Prochain livre à marquer après `after`. */
  next(after: number): number | null {
    const row = this.db
      .prepare<[number], { id: number }>(
        `SELECT id FROM books WHERE uuid_in_file = 0 AND id > ? AND id NOT IN (SELECT book_id FROM marking_issues) ORDER BY id LIMIT 1`,
      )
      .get(after);
    return row?.id ?? null;
  }

  /** `undefined` si le livre n'existe plus, ou porte déjà l'identifiant. */
  find(bookId: number): MarkTarget | undefined {
    const row = this.db.prepare<[number], BookRow>('SELECT *, id AS book_id FROM books WHERE id = ? AND uuid_in_file = 0').get(bookId);
    return row && toBookRecord(row);
  }

  note(bookId: number, reason: MarkingReason): void {
    this.db
      .prepare('INSERT OR REPLACE INTO marking_issues (book_id, kind, reason) SELECT id, ?, ? FROM books WHERE id = ?')
      .run(MARKING_REASONS[reason], reason, bookId);
  }

  counts(): MarkingCounts {
    return this.db
      .prepare<[], MarkingCounts>(
        `SELECT COUNT(*) AS total, COALESCE(SUM(b.uuid_in_file), 0) AS marked,
                COUNT(*) FILTER (WHERE NOT b.uuid_in_file AND i.kind = 'unmodifiable') AS unmodifiable,
                COUNT(*) FILTER (WHERE NOT b.uuid_in_file AND i.kind = 'failed') AS failed
           FROM books b LEFT JOIN marking_issues i ON i.book_id = b.id`,
      )
      .get()!;
  }

  /** Livres laissés intacts que ce compte voit : le titre de ceux des autres ne lui est pas montré. */
  issues(userId: number, limit: number): MarkingIssue[] {
    return this.db
      .prepare<[number, number], MarkingIssue>(
        `SELECT b.id, b.title, i.reason FROM marking_issues i JOIN books k ON k.id = i.book_id AND k.uuid_in_file = 0
           JOIN ${LIBRARY} b ON b.book_id = i.book_id AND b.user_id = ? AND b.deleted_at IS NULL
          ORDER BY i.kind, b.sort_title COLLATE NOCASE, b.id LIMIT ?`,
      )
      .all(userId, limit);
  }
}
