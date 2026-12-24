import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type yauzl from 'yauzl';
import { sniffImageExtension, type CoverExtension } from '../epub/cover.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import type { BookRecord, BooksRepo } from '../repos/books.js';
import { CbzFormatError, SIGNATURE_BYTES, comparePages, isPageName, listFiles, openZipRegion, readEntry } from './archive.js';

const IMAGE_TYPES: Record<CoverExtension, string> = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };

export interface ComicPage {
  type: string;
  size: number;
  /** À consommer ou à détruire : le fichier reste ouvert jusque-là. */
  stream: Readable;
}

/**
 * Ouvre le fichier **reçu**, qu'aucune correction ne modifie : elles n'écrivent qu'après lui (`editCbz`). Les pages se lisent
 * donc sans attendre une écriture en cours, et leurs numéros ne changent jamais. Une page est reconnue à son nom, comme dans
 * KOReader : une image abîmée garde son numéro.
 */
async function withPages<T>(books: BooksRepo, booksDir: string, book: BookRecord, use: (file: FileHandle, zip: yauzl.ZipFile, pages: yauzl.Entry[]) => Promise<T>): Promise<T> {
  const size = books.findCbzOriginal(book.book_id)?.size ?? book.file_size;
  const file = await open(path.join(booksDir, book.file_path), 'r').catch(() => {
    throw new HttpError(404, 'book.fileNotFound');
  });
  try {
    const zip = await openZipRegion(file, size);
    const pages = (await listFiles(zip)).filter((entry) => isPageName(entry.fileName));
    return await use(file, zip, pages);
  } catch (error) {
    await file.close();
    if (error instanceof CbzFormatError) throw new HttpError(422, msg('cbz.invalid', { reason: error.text }));
    throw error;
  }
}

export function countPages(books: BooksRepo, booksDir: string, book: BookRecord): Promise<number> {
  return withPages(books, booksDir, book, async (file, _zip, pages) => {
    await file.close();
    return pages.length;
  });
}

/** Ouvre la page `number` (à partir de 1). Son type vient de son contenu, jamais de son nom ; autre chose qu'une image est refusé. */
export function openPage(books: BooksRepo, booksDir: string, book: BookRecord, number: number): Promise<ComicPage> {
  return withPages(books, booksDir, book, async (file, zip, pages) => {
    const entry = pages.sort((a, b) => comparePages(a.fileName, b.fileName))[number - 1];
    if (!entry) throw new HttpError(404, 'book.pageNotFound');

    const chunks = readEntry(zip, entry);
    let start = Buffer.alloc(0);
    while (start.length < SIGNATURE_BYTES) {
      const { done, value } = await chunks.next();
      if (done) break;
      start = Buffer.concat([start, value]);
    }
    const extension = sniffImageExtension(start);
    if (!extension) {
      await chunks.return(undefined);
      throw new HttpError(422, 'book.pageUnreadable');
    }

    const content = async function* (): AsyncGenerator<Buffer> {
      yield start;
      yield* chunks;
    };
    const stream = Readable.from(content(), { objectMode: false });
    stream.once('close', () => {
      chunks
        .return(undefined)
        .then(() => file.close())
        .catch((error: unknown) => console.error(error));
    });
    return { type: IMAGE_TYPES[extension], size: entry.uncompressedSize, stream };
  });
}
