import type { Db } from '../db.js';
import { CONCERNED, firstHolder, LIBRARY, recognizedFiles } from './library.js';

/** Fichier reçu d'un compte, avant réécriture. */
export interface ReceivedFile {
  hashMd5: string;
  /** Empreinte partielle KOReader. */
  partialMd5: string;
}

/**
 * Mémoire des livres supprimés par chaque compte : la liseuse ne les propose ni ne les renvoie. Seules les empreintes que
 * le compte connaissait y entrent. En mode commun, une suppression vaut pour tous les comptes, et sa levée aussi. Chaque
 * fonction est à appeler dans la transaction qui supprime ou rétablit le livre.
 */

/** Avant la suppression, tant que les livres sont encore visibles. */
export function rememberRemovals(db: Db, userId: number, bookIds: number[]): void {
  const params = { userId, books: JSON.stringify(bookIds) };
  const files = recognizedFiles(
    "(b.user_id = @userId OR (SELECT mode FROM library_mode) = 'shared') AND b.book_id IN (SELECT value FROM json_each(@books))",
  );
  // `files` a toujours une ligne par livre visible : la version courante est connue de tous ceux qui le voient.
  db.prepare(`INSERT OR IGNORE INTO removals (user_id, book_id) SELECT DISTINCT user_id, book_id FROM (${files})`).run(params);
  db.prepare(
    `INSERT OR IGNORE INTO removed_files (removal_id, hash_md5, partial_md5, edition, same_text)
     SELECT r.id, f.hash_md5, f.partial_md5, f.edition, f.same_text FROM (${files}) f JOIN removals r ON r.user_id = f.user_id AND r.book_id = f.book_id`,
  ).run(params);
}

/** À la purge, avant que le livre perde ses détenteurs : retient qui aura encore le droit de le faire revenir. */
export function rememberRights(db: Db, userId: number, bookId: number): void {
  db.prepare(
    `UPDATE removals SET could_delete = (SELECT mode FROM library_mode) = 'private' OR user_id IS ${firstHolder('user_id', 'removals.book_id')}
      WHERE ${CONCERNED} AND book_id = ?`,
  ).run(userId, bookId);
}

/**
 * Condition sur `r` (`removals`), pour un livre qui n'est plus visible : ce compte peut le faire revenir. En mode commun,
 * le retour vaut pour tous : il faut le droit de supprimer. Un livre à la corbeille n'est dans `LIBRARY` que pour ceux qui l'ont.
 */
const MAY_RETURN = `((SELECT mode FROM library_mode) = 'private'
  OR (SELECT role FROM users WHERE id = r.user_id) = 'admin'
  OR CASE WHEN r.book_id IS NULL THEN r.could_delete
          ELSE EXISTS (SELECT 1 FROM ${LIBRARY} b WHERE b.user_id = r.user_id AND b.book_id = r.book_id) END)`;

/** Suppression par ce compte d'un livre qui avait l'une de ces empreintes complètes, s'il y en a une. */
export function findRemoval(db: Db, userId: number, hashes: string[]): { mayReturn: boolean } | undefined {
  const row = db
    .prepare<[number, string], { may_return: number | null }>(
      `SELECT MIN(${MAY_RETURN}) AS may_return FROM removals r JOIN removed_files f ON f.removal_id = r.id
        WHERE r.user_id = ? AND f.hash_md5 IN (SELECT value FROM json_each(?))`,
    )
    .get(userId, JSON.stringify(hashes));
  return row === undefined || row.may_return === null ? undefined : { mayReturn: row.may_return === 1 };
}

/** Empreintes de cet inventaire dont le livre a été supprimé, n'est plus visible, et que ce compte peut faire revenir. */
export function listReturnable(db: Db, userId: number, inventoryId: number): string[] {
  return db
    .prepare<{ userId: number; inventoryId: number }, { partial_md5: string }>(
      `WITH recognized AS MATERIALIZED (
         SELECT DISTINCT partial_md5 FROM (${recognizedFiles('b.user_id = @userId')}))
       SELECT DISTINCT i.partial_md5
         FROM removals r JOIN removed_files f ON f.removal_id = r.id
         JOIN device_inventory_books i ON i.inventory_id = @inventoryId AND i.partial_md5 = f.partial_md5
        WHERE r.user_id = @userId
          AND NOT EXISTS (SELECT 1 FROM recognized x WHERE x.partial_md5 = i.partial_md5)
          AND NOT EXISTS (SELECT 1 FROM ${LIBRARY} b WHERE b.user_id = r.user_id AND b.book_id = r.book_id AND b.deleted_at IS NULL)
          AND ${MAY_RETURN}
        ORDER BY i.partial_md5`,
    )
    .all({ userId, inventoryId })
    .map((row) => row.partial_md5);
}

/** Autre forme d'un livre supprimé, apprise par un envoi refusé : la liseuse ne la proposera plus. */
export function rememberFile(db: Db, userId: number, bookId: number | null, hashes: string[], file: ReceivedFile): void {
  if (bookId !== null) db.prepare('INSERT OR IGNORE INTO removals (user_id, book_id) VALUES (?, ?)').run(userId, bookId);
  db.prepare(
    `INSERT OR REPLACE INTO removed_files (removal_id, hash_md5, partial_md5)
     SELECT r.id, ?, ? FROM removals r
      WHERE r.user_id = ? AND (r.book_id = ? OR EXISTS (
        SELECT 1 FROM removed_files f WHERE f.removal_id = r.id AND f.hash_md5 IN (SELECT value FROM json_each(?))))`,
  ).run(file.hashMd5, file.partialMd5, userId, bookId, JSON.stringify(hashes));
}

/**
 * Livre ajouté de nouveau : retrouvé par son identifiant ou, après une purge, par ses empreintes complètes. Les fichiers
 * que chaque compte en avait sont rattachés au livre : leurs copies sont reconnues au lieu d'être proposées en double.
 */
export function liftRemovals(db: Db, userId: number, bookId: number, hashes: string[]): void {
  const lifted = db
    .prepare<[number, number, string], { id: number }>(
      `SELECT id FROM removals
        WHERE ${CONCERNED} AND (book_id = ? OR id IN (
          SELECT removal_id FROM removed_files WHERE hash_md5 IN (SELECT value FROM json_each(?))))`,
    )
    .all(userId, bookId, JSON.stringify(hashes));
  for (const { id } of lifted) {
    db.prepare(
      `INSERT OR IGNORE INTO uploaded_files (user_id, hash_md5, partial_md5, book_id, edition, same_text)
       SELECT r.user_id, f.hash_md5, f.partial_md5, ?, f.edition, f.same_text FROM removals r JOIN removed_files f ON f.removal_id = r.id
        WHERE r.id = ? AND f.partial_md5 IS NOT NULL`,
    ).run(bookId, id);
    db.prepare('DELETE FROM removals WHERE id = ?').run(id);
  }
}

/** Livre restauré, sauf pour un détenteur qui le garde à la corbeille. À appeler après la restauration. */
export function liftRestored(db: Db, userId: number, bookId: number): void {
  db.prepare(
    `DELETE FROM removals
      WHERE ${CONCERNED} AND book_id = ? AND NOT EXISTS (
        SELECT 1 FROM library_entries e
         WHERE e.user_id = removals.user_id AND e.book_id = removals.book_id AND e.deleted_at IS NOT NULL)`,
  ).run(userId, bookId);
}
