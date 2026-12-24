import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { serializeBook } from '../epub/edit.js';
import { HttpError } from '../lib/errors.js';
import type { BookRecord, BooksRepo } from '../repos/books.js';
import { readRange } from './archive.js';
import { readExactly } from './ending.js';

async function* readVersion(file: FileHandle, fixed: number, ending: Buffer): AsyncGenerator<Buffer> {
  yield* readRange(file, 0, fixed);
  if (ending.length > 0) yield ending;
}

/**
 * Ouvre un CBZ pour l'envoyer en entier, dans la version décrite par la fiche rendue. Une correction écrit dans ce même
 * fichier, et peut survenir pendant l'envoi : elle n'en change que la fin, lue ici d'avance (l'index de l'archive et
 * `ComicInfo.xml`, jamais les pages). `findBook` est appelé à l'abri de toute écriture.
 */
export function openComic(books: BooksRepo, booksDir: string, findBook: () => BookRecord): Promise<{ book: BookRecord; stream: Readable }> {
  return serializeBook(findBook(), async () => {
    const book = findBook();
    const file = await open(path.join(booksDir, book.file_path), 'r').catch(() => {
      throw new HttpError(404, 'book.fileNotFound');
    });
    try {
      // Présente seulement si une écriture n'a pas pu être annulée : la bonne fin est alors celle de la base.
      const failed = books.findCbzWrite(book.book_id);
      const fixed = failed?.start ?? books.findCbzOriginal(book.book_id)?.size ?? book.file_size;
      const ending = failed?.ending ?? (await readExactly(file, fixed, book.file_size - fixed));
      const stream = Readable.from(readVersion(file, fixed, ending), { objectMode: false });
      stream.once('close', () => void file.close().catch((error: unknown) => console.error(error)));
      return { book, stream };
    } catch (error) {
      await file.close();
      throw error;
    }
  });
}
