import { open } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { HttpError } from '../lib/errors.js';
import type { BookRecord } from '../repos/books.js';
import { serializeBook } from './edit.js';

/**
 * Ouvre un EPUB pour l'envoyer, dans la version décrite par la fiche rendue : ouvert à l'abri de toute écriture, il reste lisible
 * même remplacé pendant l'envoi.
 */
export function openEpub(booksDir: string, findBook: () => BookRecord): Promise<{ book: BookRecord; stream: Readable }> {
  return serializeBook(findBook(), async () => {
    const book = findBook();
    const file = await open(path.join(booksDir, book.file_path), 'r').catch(() => {
      throw new HttpError(404, 'book.fileNotFound');
    });
    return { book, stream: file.createReadStream() };
  });
}
