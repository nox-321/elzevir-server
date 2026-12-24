import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import { serializeBook } from '../epub/edit.js';
import { HttpError } from '../lib/errors.js';
import type { BookRecord, BooksRepo } from '../repos/books.js';
import { readRange } from './archive.js';
import { readExactly } from './ending.js';

/** Partie d'un fichier : de `start` à `end` exclu. */
export interface Part {
  start: number;
  end: number;
}

async function* readVersion(file: FileHandle, fixed: number, ending: Buffer, { start, end }: Part): AsyncGenerator<Buffer> {
  yield* readRange(file, start, Math.min(end, fixed));
  const rest = ending.subarray(Math.max(0, start - fixed), Math.max(0, end - fixed));
  if (rest.length > 0) yield rest;
}

/**
 * Ouvre un CBZ pour l'envoyer, dans la version décrite par la fiche rendue. Une correction écrit dans ce même
 * fichier, et peut survenir pendant l'envoi : elle n'en change que la fin, lue ici d'avance (l'index de l'archive et
 * `ComicInfo.xml`, jamais les pages). `findBook` et `choosePart` sont appelés à l'abri de toute écriture. `choosePart` choisit
 * la partie à envoyer, d'après la version ouverte ; à défaut, tout le fichier.
 */
export function openComic(
  books: BooksRepo,
  booksDir: string,
  findBook: () => BookRecord,
  choosePart?: (book: BookRecord) => Part | null,
): Promise<{ book: BookRecord; part: Part | null; stream: Readable }> {
  return serializeBook(findBook(), async () => {
    const book = findBook();
    const part = choosePart?.(book) ?? null;
    const file = await open(path.join(booksDir, book.file_path), 'r').catch(() => {
      throw new HttpError(404, 'book.fileNotFound');
    });
    try {
      // Présente seulement si une écriture n'a pas pu être annulée : la bonne fin est alors celle de la base.
      const failed = books.findCbzWrite(book.book_id);
      const fixed = failed?.start ?? books.findCbzOriginal(book.book_id)?.size ?? book.file_size;
      const ending = failed?.ending ?? (await readExactly(file, fixed, book.file_size - fixed));
      const stream = Readable.from(readVersion(file, fixed, ending, part ?? { start: 0, end: book.file_size }), { objectMode: false });
      stream.once('close', () => void file.close().catch((error: unknown) => console.error(error)));
      return { book, part, stream };
    } catch (error) {
      await file.close();
      throw error;
    }
  });
}

export const versionTag = (book: BookRecord): string => `"${book.file_hash_md5}"`;

/**
 * Partie demandée pour reprendre un téléchargement (`Range`) ; `null` : tout le fichier. C'est le cas dès que `If-Range` ne
 * désigne pas la version actuelle : le livre a été corrigé, ce que le client a déjà ne vaut plus rien. Une demande de
 * plusieurs parties est ignorée, comme la norme le permet. `416` au-delà de la fin.
 */
export function requestedPart(req: Request, res: Response, book: BookRecord): Part | null {
  const version = req.get('if-range');
  if (req.method !== 'GET' || (version !== undefined && version !== versionTag(book))) return null;
  const ranges = req.range(book.file_size);
  if (ranges === -1) {
    res.setHeader('Content-Range', `bytes */${book.file_size}`);
    throw new HttpError(416, 'request.rangeNotSatisfiable');
  }
  if (!Array.isArray(ranges) || ranges.type !== 'bytes' || ranges.length !== 1) return null;
  const [range] = ranges;
  return range ? { start: range.start, end: range.end + 1 } : null;
}

/** En-têtes qui décrivent l'envoi. L'état est `206` si `part` est donnée, `200` sinon. */
export function comicHeaders(book: BookRecord, part: Part | null): Record<string, string> {
  return {
    'Accept-Ranges': 'bytes',
    ETag: versionTag(book),
    'Content-Length': String(part ? part.end - part.start : book.file_size),
    ...(part ? { 'Content-Range': `bytes ${part.start}-${part.end - 1}/${book.file_size}` } : {}),
  };
}

/**
 * Une fois cet envoi terminé, le client a-t-il tout le fichier, dans cette version ? Pour la fin seule, il faut qu'il ait
 * nommé la version dont il avait le début.
 */
export function completesFile(req: Request, book: BookRecord, part: Part | null): boolean {
  return !part || (part.end === book.file_size && (part.start === 0 || req.get('if-range') !== undefined));
}
