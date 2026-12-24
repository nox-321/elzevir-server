import path from 'node:path';
import type { BooksRepo } from '../repos/books.js';
import { partialMd5File } from './hash.js';

export interface PartialHashBackfillDeps {
  books: BooksRepo;
  booksDir: string;
  /** Sortie des échecs (par défaut : stderr). */
  logError?: (message: string) => void;
}

export interface PartialHashBackfillResult {
  updated: number;
  failed: number;
}

/**
 * Rattrapage exécuté au démarrage, avant `listen` : calcule le hash partiel des livres (corbeille comprise) dont le hash
 * courant n'en a pas. Idempotent. Un fichier absent ou illisible est journalisé et n'interrompt pas la boucle.
 */
export async function backfillPartialHashes(deps: PartialHashBackfillDeps): Promise<PartialHashBackfillResult> {
  const logError = deps.logError ?? ((message: string): void => console.error(message));
  const result: PartialHashBackfillResult = { updated: 0, failed: 0 };
  for (const target of deps.books.listMissingPartialHashes()) {
    try {
      const partialMd5 = await partialMd5File(path.join(deps.booksDir, target.file_path));
      deps.books.setPartialHash(target.book_id, target.hash_md5, partialMd5);
      result.updated += 1;
    } catch (error) {
      result.failed += 1;
      const reason = error instanceof Error ? error.message : String(error);
      logError(`[kosync] Hash partiel non calculé pour le livre #${target.book_id} : ${reason}`);
    }
  }
  return result;
}
