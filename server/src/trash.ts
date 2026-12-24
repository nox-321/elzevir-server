import { rmSync } from 'node:fs';
import path from 'node:path';
import type { BookFiles, BooksRepo } from './repos/books.js';

export interface PurgeDeps {
  books: BooksRepo;
  booksDir: string;
  coversDir: string;
}

const DAILY_MS = 24 * 60 * 60 * 1000;

/**
 * Efface les fichiers de livres déjà supprimés de la base. À appeler sans rien attendre après la transaction : SQLite
 * peut réattribuer aussitôt les identifiants libérés, qui nomment les couvertures. Un fichier récalcitrant est signalé,
 * sans faire échouer la suppression.
 */
export function removeBookFiles({ booksDir, coversDir }: Omit<PurgeDeps, 'books'>, books: BookFiles[]): void {
  for (const { file_path: filePath, cover_path: coverPath } of books) {
    for (const file of [path.join(booksDir, filePath), ...(coverPath ? [path.join(coversDir, coverPath)] : [])]) {
      try {
        rmSync(file, { force: true });
      } catch (error) {
        console.error(`[livres] Fichier non supprimé : ${file}`, error);
      }
    }
  }
}

/**
 * Purge définitive d'un livre en corbeille : il quitte la bibliothèque du compte, et ses fichiers sont effacés si plus
 * personne ne le détient. Idempotent : `false` si le livre n'est pas (ou plus) dans la corbeille.
 */
export function purgeBook(deps: PurgeDeps, target: { id: number; ownerId?: number }): boolean {
  const purged = deps.books.purgeEntry(target.id, target.ownerId);
  if (!purged) return false;
  if (purged.files) removeBookFiles(deps, [purged.files]);
  process.stdout.write(
    `[corbeille] Purge définitive du livre #${target.id} (« ${purged.title} »)${purged.files ? '' : ', fichier conservé'}.\n`,
  );
  return true;
}

/** Purge tous les livres en corbeille dont `deleted_at < datetime('now', '-N days')`. */
export function purgeExpiredBooks(deps: PurgeDeps, retentionDays: number): number {
  return deps.books.listExpiredTrashIds(retentionDays).filter((id) => purgeBook(deps, { id })).length;
}

/** Lance la purge automatique au démarrage puis toutes les 24 h (timer `unref()`). */
export function startTrashPurgeScheduler(deps: PurgeDeps, retentionDays: number): NodeJS.Timeout {
  const run = (): void => {
    try {
      purgeExpiredBooks(deps, retentionDays);
    } catch (error) {
      console.error('[corbeille] Échec de la purge automatique :', error);
    }
  };

  run();
  const timer = setInterval(run, DAILY_MS);
  timer.unref();
  return timer;
}
