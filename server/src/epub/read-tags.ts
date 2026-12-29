import { open } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import { readArchiveIndex } from '../cbz/ending.js';
import { parseComicInfo, readTags as readComicTags } from '../cbz/metadata.js';
import type { BookFormat } from '../formats.js';
import { cleanTags } from '../library/tags.js';
import type { BooksRepo } from '../repos/books.js';
import { serializeBook } from './edit.js';
import { OpfError, parseOpf } from './opf.js';
import type { EpubContext } from './types.js';
import { EpubFormatError, ZipArchive, readEpubPackage } from './unzip.js';

async function readFileTags(filePath: string, format: BookFormat): Promise<string[]> {
  if (format === 'cbz') {
    const file = await open(filePath, 'r');
    try {
      const index = await readArchiveIndex(file, (await file.stat()).size);
      const fields = parseComicInfo(index?.comicInfo?.content ?? null)?.fields;
      return fields ? readComicTags(fields) : [];
    } finally {
      await file.close();
    }
  }
  let archive: ZipArchive | undefined;
  try {
    archive = await ZipArchive.open(filePath);
    return cleanTags(parseOpf((await readEpubPackage(archive)).opfXml).subjects ?? []);
  } catch (error) {
    // Livre abîmé : il n'y a pas d'étiquettes à y lire, ni maintenant ni plus tard.
    if (error instanceof EpubFormatError || error instanceof OpfError) return [];
    throw error;
  } finally {
    archive?.close();
  }
}

/** Lit les étiquettes d'un livre entré avant la 1.7.0, sans toucher à son fichier. À appeler sous `serializeBook`. */
export async function learnTags({ books, booksDir }: Pick<EpubContext, 'books' | 'booksDir'>, bookId: number): Promise<void> {
  const book = books.findUntagged(bookId);
  if (book) books.saveReadTags(bookId, await readFileTags(path.join(booksDir, book.file_path), book.format));
}

/**
 * Rattrapage lancé une fois la bibliothèque accessible, un livre après l'autre. Un fichier absent ou illisible sera relu au
 * prochain démarrage. `signal` : arrêt du serveur.
 */
export async function backfillTags(
  deps: { books: BooksRepo; booksDir: string; logError?: (message: string) => void },
  signal?: AbortSignal,
): Promise<{ read: number; failed: number }> {
  const logError = deps.logError ?? ((message: string): void => console.error(message));
  const result = { read: 0, failed: 0 };
  for (const bookId of deps.books.listUntagged()) {
    if (signal?.aborted) break;
    try {
      await serializeBook({ book_id: bookId }, () => learnTags(deps, bookId));
      result.read += 1;
    } catch (error) {
      result.failed += 1;
      logError(`[livres] Étiquettes non lues pour le livre #${bookId} : ${error instanceof Error ? error.message : String(error)}`);
    }
    await breathe();
  }
  return result;
}
