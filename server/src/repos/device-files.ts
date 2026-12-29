import type { Db } from '../db.js';
import { recognizedFiles } from './library.js';

/**
 * Livres visibles du compte dans le dernier inventaire de cette liseuse, avec les empreintes de leurs copies (`files` du contrat). Ni
 * un fichier commun à plusieurs livres, ni celui d'un doublon fusionné dont le texte diffère : on ne sait pas quoi y changer.
 */
export function deviceFiles(db: Db, userId: number, deviceId: string): Map<number, string[]> {
  const rows = db
    .prepare<{ userId: number; deviceId: string }, { partial_md5: string; book_id: number }>(
      `WITH files AS MATERIALIZED (
         SELECT partial_md5, MIN(book_id) AS book_id FROM (${recognizedFiles('b.user_id = @userId')})
          WHERE partial_md5 IS NOT NULL GROUP BY partial_md5 HAVING COUNT(DISTINCT id) = 1 AND MIN(same_text) = 1)
       SELECT DISTINCT f.partial_md5, f.book_id
         FROM devices k JOIN device_inventories d ON d.identified_id = k.id
         JOIN device_inventory_books i ON i.inventory_id = d.id JOIN files f ON f.partial_md5 = i.partial_md5
        WHERE k.user_id = @userId AND lower(k.device_id) = @deviceId ORDER BY f.partial_md5`,
    )
    .all({ userId, deviceId });
  const books = new Map<number, string[]>();
  for (const { partial_md5: file, book_id: book } of rows) books.set(book, [...(books.get(book) ?? []), file]);
  return books;
}
