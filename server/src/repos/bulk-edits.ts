import type { Db } from '../db.js';
import type { Author } from '../epub/types.js';
import { LIBRARY } from './library.js';

/** Corrections communes à plusieurs livres ; une clé absente laisse la valeur de chacun. */
export interface BulkChanges {
  authors?: Author[] | undefined;
  series?: string | null | undefined;
  language?: string | null | undefined;
  add_tags?: string[] | undefined;
  remove_tags?: string[] | undefined;
}

/** `interrupted` : arrêt du serveur pendant le travail. `space` : disque presque plein. */
export type BulkEditState = 'running' | 'stopped' | 'interrupted' | 'space' | 'error' | 'done';

/** `databaseOnly` : fiche corrigée, mais pas le fichier, que l'on ne sait pas modifier. Les autres : livre laissé intact. */
export const BULK_EDIT_REASONS = ['databaseOnly', 'forbidden', 'damaged', 'missing', 'error'] as const;
export type BulkEditReason = (typeof BULK_EDIT_REASONS)[number];

export interface BulkEditOverview {
  state: BulkEditState;
  changes: BulkChanges;
  /** Epoch en secondes. */
  started_at: number;
  finished_at: number | null;
  total: number;
  processed: number;
  issues: Array<{ id: number; title: string; reason: BulkEditReason }>;
}

export interface BulkEditStep {
  edit_id: number;
  user_id: number;
  entry_id: number;
  changes: BulkChanges;
}

const MAX_ISSUES = 200;

/** Correction de plusieurs livres de chaque compte, une à la fois, et ce qu'il en reste à faire. */
export class BulkEditsRepo {
  constructor(private readonly db: Db) {}

  /** Remplace la précédente, terminée. `false` si elle ne l'est pas. Un livre que le compte ne voit pas est écarté. */
  create(userId: number, ids: readonly number[], changes: BulkChanges, now: number): boolean {
    const run = this.db.transaction((): boolean => {
      if ((this.state(userId) ?? 'done') !== 'done') return false;
      this.remove(userId);
      const { lastInsertRowid: editId } = this.db
        .prepare("INSERT INTO bulk_edits (user_id, state, changes, started_at) VALUES (?, 'running', ?, ?)")
        .run(userId, JSON.stringify(changes), now);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO bulk_edit_books (edit_id, entry_id, rank)
           SELECT ?, b.id, i.key FROM json_each(?) i JOIN ${LIBRARY} b ON b.id = i.value WHERE b.user_id = ? AND b.deleted_at IS NULL`,
        )
        .run(editId, JSON.stringify(ids), userId);
      return true;
    });
    return run.immediate();
  }

  state(userId: number): BulkEditState | null {
    return this.db.prepare<[number], BulkEditState>('SELECT state FROM bulk_edits WHERE user_id = ?').pluck().get(userId) ?? null;
  }

  /** Reprend où elle en était ; si elle est terminée, réessaie les livres laissés intacts. */
  resume(userId: number, now: number): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE bulk_edit_books SET outcome = NULL WHERE outcome NOT IN ('done', 'databaseOnly')
              AND edit_id = (SELECT id FROM bulk_edits WHERE user_id = ? AND state = 'done')`,
        )
        .run(userId);
      this.db.prepare("UPDATE bulk_edits SET state = 'running', started_at = ?, finished_at = NULL WHERE user_id = ? AND state != 'running'").run(now, userId);
    })();
  }

  remove(userId: number): void {
    this.db.prepare('DELETE FROM bulk_edits WHERE user_id = ?').run(userId);
  }

  stop(userId: number, now: number): void {
    this.db.prepare("UPDATE bulk_edits SET state = 'stopped', finished_at = ? WHERE user_id = ? AND state = 'running'").run(now, userId);
  }

  /** Toutes les corrections en cours s'arrêtent là. */
  suspend(state: BulkEditState, now: number): void {
    this.db.prepare("UPDATE bulk_edits SET state = ?, finished_at = ? WHERE state = 'running'").run(state, now);
  }

  /** Prochain livre à corriger ; les comptes passent à tour de rôle. Les corrections qui n'en ont plus sont terminées. */
  next(now: number): BulkEditStep | null {
    this.db
      .prepare(
        `UPDATE bulk_edits SET state = 'done', finished_at = ?
          WHERE state = 'running' AND NOT EXISTS (SELECT 1 FROM bulk_edit_books b WHERE b.edit_id = bulk_edits.id AND b.outcome IS NULL)`,
      )
      .run(now);
    const row = this.db
      .prepare<[], Omit<BulkEditStep, 'changes'> & { changes: string }>(
        `SELECT e.id AS edit_id, e.user_id, b.entry_id, e.changes FROM bulk_edits e JOIN bulk_edit_books b ON b.edit_id = e.id
          WHERE e.state = 'running' AND b.outcome IS NULL ORDER BY b.rank, e.id LIMIT 1`,
      )
      .get();
    return row ? { ...row, changes: JSON.parse(row.changes) as BulkChanges } : null;
  }

  note({ edit_id: editId, entry_id: entryId }: BulkEditStep, outcome: BulkEditReason | 'done'): void {
    this.db.prepare('UPDATE bulk_edit_books SET outcome = ? WHERE edit_id = ? AND entry_id = ?').run(outcome, editId, entryId);
  }

  overview(userId: number): BulkEditOverview | null {
    const row = this.db
      .prepare<[number], Omit<BulkEditOverview, 'changes' | 'issues'> & { id: number; changes: string }>(
        `SELECT e.id, e.state, e.changes, e.started_at, e.finished_at, COUNT(b.entry_id) AS total, COUNT(b.outcome) AS processed
           FROM bulk_edits e LEFT JOIN bulk_edit_books b ON b.edit_id = e.id WHERE e.user_id = ? GROUP BY e.id`,
      )
      .get(userId);
    if (!row) return null;
    const { id, changes, ...rest } = row;
    const issues = this.db
      .prepare<[number, number], BulkEditOverview['issues'][number]>(
        `SELECT b.id, b.title, i.outcome AS reason FROM bulk_edit_books i JOIN ${LIBRARY} b ON b.id = i.entry_id
          WHERE i.edit_id = ? AND i.outcome != 'done' AND b.user_id = ? AND b.deleted_at IS NULL ORDER BY i.rank LIMIT ${MAX_ISSUES}`,
      )
      .all(id, userId);
    return { ...rest, changes: JSON.parse(changes) as BulkChanges, issues };
  }
}
