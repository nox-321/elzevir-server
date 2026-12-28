import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync } from 'node:fs';
import { copyFile, link } from 'node:fs/promises';
import path from 'node:path';
import { removeQuiet } from '../lib/atomic.js';
import type { BookFields, EpubWrite, FileVersion } from '../repos/books.js';
import { md5File } from './hash.js';
import type { EpubContext } from './types.js';

/** Rend durable un renommage ; certains systèmes de fichiers ne savent pas synchroniser un dossier. */
function syncFolder(folder: string): void {
  try {
    const handle = openSync(folder, 'r');
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  } catch {
    // Rien de plus à faire.
  }
}

/**
 * Met `temp` (complet et sur le disque) à la place du fichier d'un livre. À appeler sous `serializeBook`.
 *
 * Le fichier et la base ne peuvent pas changer au même instant : ce qui va arriver est d'abord noté dans la base
 * (`epub_writes`), sur le disque. Arrêté à n'importe quel moment, le serveur trouve au démarrage l'ancien fichier ou le
 * nouveau, entiers, et met la base d'accord avec lui. `commit` enregistre la nouvelle version dans une transaction, et appelle
 * la fonction reçue juste avant de la valider ; si elle échoue, l'ancien fichier revient.
 */
export async function replaceEpub<T>(
  { books, booksDir, tmpDir }: EpubContext,
  book: { book_id: number; file_path: string },
  temp: string,
  version: FileVersion,
  fields: BookFields | null,
  commit: (commitFile: () => void) => T,
): Promise<T> {
  const bookFile = path.join(booksDir, book.file_path);
  const previous = path.join(tmpDir, `${randomUUID()}.old`);
  let moved = false;
  try {
    await link(bookFile, previous).catch(() => copyFile(bookFile, previous));
    books.beginEpubWrite(book.book_id, version, fields);
    try {
      return commit(() => {
        renameSync(temp, bookFile);
        moved = true;
        syncFolder(booksDir);
      });
    } catch (error) {
      try {
        if (moved) {
          renameSync(previous, bookFile);
          syncFolder(booksDir);
        }
        books.endEpubWrite(book.book_id);
      } catch (failure) {
        console.error(`[livres] « ${book.file_path} » : écriture non annulée, nouvel essai au prochain démarrage :`, failure);
      }
      throw error;
    }
  } finally {
    await removeQuiet(previous);
  }
}

/** Remplacement interrompu : terminé si le nouveau fichier est en place, oublié sinon. */
async function settle({ books, booksDir }: EpubContext, write: EpubWrite): Promise<boolean> {
  const hash = await md5File(path.join(booksDir, write.file_path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (hash === write.hash_md5) {
    books.finishEpubWrite(write);
    return true;
  }
  books.endEpubWrite(write.book_id);
  return false;
}

/** À appeler sous `serializeBook`, avant de toucher de nouveau au fichier. */
export async function settleEpubWrite(ctx: EpubContext, bookId: number): Promise<void> {
  for (const write of ctx.books.listEpubWrites(bookId)) await settle(ctx, write);
}

/** À appeler au démarrage, avant toute lecture. */
export async function settleInterruptedEpubWrites(ctx: EpubContext): Promise<{ finished: number; dropped: number; failed: number }> {
  const result = { finished: 0, dropped: 0, failed: 0 };
  for (const write of ctx.books.listEpubWrites()) {
    try {
      result[(await settle(ctx, write)) ? 'finished' : 'dropped'] += 1;
    } catch (error) {
      result.failed += 1;
      console.error(`[livres] Écriture interrompue non reprise pour « ${write.file_path} » :`, error);
    }
  }
  return result;
}
