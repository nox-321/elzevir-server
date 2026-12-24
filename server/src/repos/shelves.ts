import type { Db } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { toBookRecord, type BookRecord, type BookRow } from './books.js';
import { LIBRARY } from './library.js';

export interface ShelfSummary {
  id: number;
  name: string;
  position: number;
  book_count: number;
}

export interface BookShelfRef {
  id: number;
  name: string;
}

export interface ShelfPatch {
  name?: string;
  position?: number;
}

const SHELF_QUERY = `SELECT s.id, s.name, s.position,
       (SELECT COUNT(*) FROM shelf_books sb JOIN ${LIBRARY} b ON b.book_id = sb.book_id
         WHERE sb.shelf_id = s.id AND b.user_id = s.user_id AND b.deleted_at IS NULL) AS book_count
  FROM shelves s`;

/**
 * Accès aux étagères. **Toutes** les méthodes exigent `ownerId` et filtrent dessus :
 * aucune étagère commune, cloisonnement strict entre comptes. On peut ranger tout livre visible. Les livres sont désignés par leur entrée de bibliothèque ;
 * `shelf_books` range le livre commun.
 */
export class ShelvesRepo {
  constructor(private readonly db: Db) {}

  list(ownerId: number): ShelfSummary[] {
    return this.db
      .prepare<[number], ShelfSummary>(
        `${SHELF_QUERY}
          WHERE s.user_id = ?
          ORDER BY s.position ASC, s.id ASC`,
      )
      .all(ownerId);
  }

  findById(ownerId: number, id: number): ShelfSummary | undefined {
    return this.db
      .prepare<[number, number], ShelfSummary>(`${SHELF_QUERY} WHERE s.id = ? AND s.user_id = ?`)
      .get(id, ownerId);
  }

  create(ownerId: number, name: string): ShelfSummary {
    const insert = this.db.transaction((): number => {
      const clash = this.db
        .prepare<[number, string], { id: number }>(
          'SELECT id FROM shelves WHERE user_id = ? AND name = ? COLLATE NOCASE',
        )
        .get(ownerId, name);
      if (clash) throw new HttpError(409, 'shelf.duplicateName');

      const posRow = this.db
        .prepare<[number], { next_pos: number }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM shelves WHERE user_id = ?',
        )
        .get(ownerId);
      const position = posRow?.next_pos ?? 0;

      const result = this.db
        .prepare('INSERT INTO shelves (user_id, name, position) VALUES (?, ?, ?)')
        .run(ownerId, name, position);
      return Number(result.lastInsertRowid);
    });

    const id = insert();
    const created = this.findById(ownerId, id);
    if (!created) throw new Error("Étagère introuvable après création.");
    return created;
  }

  update(ownerId: number, id: number, patch: ShelfPatch): ShelfSummary | undefined {
    const run = this.db.transaction((): boolean => {
      const existing = this.db
        .prepare<[number, number], { id: number; name: string; position: number }>(
          'SELECT id, name, position FROM shelves WHERE id = ? AND user_id = ?',
        )
        .get(id, ownerId);
      if (!existing) return false;

      if (patch.name !== undefined) {
        const clash = this.db
          .prepare<[number, string, number], { id: number }>(
            'SELECT id FROM shelves WHERE user_id = ? AND name = ? COLLATE NOCASE AND id != ?',
          )
          .get(ownerId, patch.name, id);
        if (clash) throw new HttpError(409, 'shelf.duplicateName');
      }

      const nextName = patch.name ?? existing.name;
      const nextPosition = patch.position ?? existing.position;
      this.db
        .prepare('UPDATE shelves SET name = ?, position = ? WHERE id = ? AND user_id = ?')
        .run(nextName, nextPosition, id, ownerId);
      return true;
    });

    if (!run()) return undefined;
    return this.findById(ownerId, id);
  }

  /** Supprime l'étagère et ses liens (`ON DELETE CASCADE`), jamais les livres. */
  delete(ownerId: number, id: number): boolean {
    const result = this.db.prepare('DELETE FROM shelves WHERE id = ? AND user_id = ?').run(id, ownerId);
    return result.changes > 0;
  }

  /** Livres non supprimés de l'étagère, triés par `shelf_books.position`. Retourne `undefined` si l'étagère est hors périmètre. */
  listBooks(ownerId: number, shelfId: number): BookRecord[] | undefined {
    const shelf = this.db
      .prepare<[number, number], { id: number }>('SELECT id FROM shelves WHERE id = ? AND user_id = ?')
      .get(shelfId, ownerId);
    if (!shelf) return undefined;

    const rows = this.db
      .prepare<[number, number], BookRow>(
        `SELECT b.*
           FROM shelf_books sb
           JOIN ${LIBRARY} b ON b.book_id = sb.book_id
          WHERE sb.shelf_id = ? AND b.user_id = ? AND b.deleted_at IS NULL
          ORDER BY sb.position ASC, b.id ASC`,
      )
      .all(shelfId, ownerId);
    return rows.map(toBookRecord);
  }

  /** Ajoute un livre actif à l'étagère (idempotent). Retourne `false` si livre ou étagère hors périmètre. */
  addBook(ownerId: number, shelfId: number, bookId: number): boolean {
    const run = this.db.transaction((): boolean => {
      const shelf = this.db
        .prepare<[number, number], { id: number }>('SELECT id FROM shelves WHERE id = ? AND user_id = ?')
        .get(shelfId, ownerId);
      if (!shelf) return false;

      const book = this.db
        .prepare<[number, number], { book_id: number }>(
          `SELECT book_id FROM ${LIBRARY} WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
        )
        .get(bookId, ownerId);
      if (!book) return false;

      const already = this.db
        .prepare<[number, number], { book_id: number }>(
          'SELECT book_id FROM shelf_books WHERE shelf_id = ? AND book_id = ?',
        )
        .get(shelfId, book.book_id);
      if (already) return true;

      const posRow = this.db
        .prepare<[number], { next_pos: number }>(
          'SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM shelf_books WHERE shelf_id = ?',
        )
        .get(shelfId);
      const position = posRow?.next_pos ?? 0;

      this.db
        .prepare('INSERT INTO shelf_books (shelf_id, book_id, position) VALUES (?, ?, ?)')
        .run(shelfId, book.book_id, position);
      return true;
    });
    return run();
  }

  /** Retire un livre d'une étagère (idempotent sur le lien). Retourne `false` si l'étagère est hors périmètre. */
  removeBook(ownerId: number, shelfId: number, bookId: number): boolean {
    const shelf = this.db
      .prepare<[number, number], { id: number }>('SELECT id FROM shelves WHERE id = ? AND user_id = ?')
      .get(shelfId, ownerId);
    if (!shelf) return false;

    this.db
      .prepare(`DELETE FROM shelf_books WHERE shelf_id = ? AND book_id = (SELECT book_id FROM ${LIBRARY} WHERE id = ? AND user_id = ?)`)
      .run(shelfId, bookId, ownerId);
    return true;
  }

  /** Réécrit `shelf_books.position` en une transaction unique. */
  reorderBooks(ownerId: number, shelfId: number, bookIds: number[]): 'not_found' | 'invalid_books' | 'ok' {
    const run = this.db.transaction((): 'not_found' | 'invalid_books' | 'ok' => {
      const shelf = this.db
        .prepare<[number, number], { id: number }>('SELECT id FROM shelves WHERE id = ? AND user_id = ?')
        .get(shelfId, ownerId);
      if (!shelf) return 'not_found';

      const currentRows = this.db
        .prepare<[number, number], { id: number | null; book_id: number }>(
          `SELECT b.id, sb.book_id
             FROM shelf_books sb
             LEFT JOIN ${LIBRARY} b ON b.book_id = sb.book_id AND b.user_id = ? AND b.deleted_at IS NULL
            WHERE sb.shelf_id = ?
            ORDER BY sb.position ASC, sb.book_id ASC`,
        )
        .all(ownerId, shelfId);

      const commonIds = new Map(currentRows.map((row) => [row.id, row.book_id]));
      const provided = new Set<number>();
      for (const id of bookIds) {
        const commonId = commonIds.get(id);
        if (commonId === undefined) return 'invalid_books';
        provided.add(commonId);
      }
      // Les livres invisibles (corbeille, partage retiré) gardent une place, à la suite.
      const ordered = [...provided, ...currentRows.map((row) => row.book_id).filter((id) => !provided.has(id))];

      const updateStmt = this.db.prepare('UPDATE shelf_books SET position = ? WHERE shelf_id = ? AND book_id = ?');
      ordered.forEach((id, index) => {
        updateStmt.run(index, shelfId, id);
      });
      return 'ok';
    });
    return run();
  }

  /**
   * Récupère les étagères de chaque livre demandé en **une seule requête** (zéro N+1).
   * Filtré sur `s.user_id = ownerId`.
   */
  mapShelvesByBookIds(ownerId: number, bookIds: number[]): Map<number, BookShelfRef[]> {
    const map = new Map<number, BookShelfRef[]>();
    if (bookIds.length === 0) return map;

    const placeholders = bookIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare<Array<number>, { entry_id: number; id: number; name: string }>(
        `SELECT b.id AS entry_id, s.id, s.name
           FROM shelf_books sb
           JOIN shelves s ON s.id = sb.shelf_id
           JOIN ${LIBRARY} b ON b.book_id = sb.book_id AND b.user_id = s.user_id
          WHERE s.user_id = ? AND b.id IN (${placeholders})
          ORDER BY s.position ASC, s.id ASC`,
      )
      .all(ownerId, ...bookIds);

    for (const row of rows) {
      const list = map.get(row.entry_id);
      const ref: BookShelfRef = { id: row.id, name: row.name };
      if (list) list.push(ref);
      else map.set(row.entry_id, [ref]);
    }
    return map;
  }
}
