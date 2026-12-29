import { pipeline } from 'node:stream';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { MAX_ENTRIES } from '../cbz/archive.js';
import { countPages, openPage } from '../cbz/pages.js';
import { comicHeaders, completesFile, openComic, requestedPart, versionTag } from '../cbz/stream.js';
import { openEpub } from '../epub/stream.js';
import { FORMATS } from '../formats.js';
import { issueKey } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { BookRecord, BooksRepo } from '../repos/books.js';
import { parsePage, type ProgressRepo, type WebProgress } from '../repos/progress.js';
import { bookId, userId } from './books.js';

export interface ReadingRouterDeps {
  books: BooksRepo;
  progress: ProgressRepo;
  booksDir: string;
  /** Horloge en millisecondes. */
  now?: () => number;
}

/** Position prise hors ligne : secondes écoulées depuis, à l'horloge du navigateur, qui peut ne pas être à l'heure. */
const age = z.number().int().min(0).max(5 * 366 * 86_400).default(0);

const positionSchema = z.strictObject({
  age,
  percentage: z.number().min(0).max(1),
  locator: z.strictObject({
    href: z.string().max(2_000),
    progression: z.number().min(0).max(1),
    cfi: z.string().max(2_000).regex(/^epubcfi\(.+\)$/, { message: issueKey('validation.cfi') }),
    device: z
      .strictObject({
        xpointer: z.string().max(2_000).regex(/^\/body\/DocFragment/).nullable(),
        text: z.string().max(1_000),
        fragment: z.number().int().min(1).max(100_000),
        fragment_progress: z.number().min(0).max(1),
      })
      .nullish(),
  }),
});

/** Le pourcentage se déduit de la page : le client ne l'envoie pas. */
const comicPositionSchema = z.strictObject({
  age,
  locator: z
    .strictObject({ page: z.number().int().min(1), pages: z.number().int().min(1).max(MAX_ENTRIES) })
    .refine(({ page, pages }) => page <= pages, { message: issueKey('validation.page') }),
});

/** Une page ouverte seule dans un onglet n'a droit à rien : c'est une image. */
const PAGE_POLICY = "default-src 'none'; sandbox";

/** Lecteur web : le fichier du livre, les pages d'une bande dessinée et la position de lecture. */
export function createReadingRouter({ books, progress, booksDir, now = Date.now }: ReadingRouterDeps): Router {
  const router = Router();

  // Le fichier part tel quel : rien n'en est extrait ni affiché par le serveur.
  router.get('/:id/file', async (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const findBook = (): BookRecord => {
      const found = books.findById(owner, id);
      if (!found) throw new HttpError(404, 'book.notFound');
      return found;
    };
    const markReceived = (hashMd5: string): void => {
      try {
        books.markReceived(owner, hashMd5);
      } catch (failure) {
        console.error(`[livres] Livre #${id} téléchargé, mais non noté comme tel :`, failure);
      }
    };
    const book = findBook();
    const headers = {
      'Content-Type': FORMATS[book.format].mime,
      'Content-Disposition': 'attachment',
      'Cache-Control': 'private, no-cache',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };

    if (book.format === 'cbz') {
      res.set(headers);
      if (req.method === 'HEAD') {
        res.set(comicHeaders(book, null)).end();
        return;
      }
      const comic = await openComic(books, booksDir, findBook, (current) => requestedPart(req, res, current));
      res.status(comic.part ? 206 : 200).set(comicHeaders(comic.book, comic.part));
      pipeline(comic.stream, res, (error) => {
        if (!error) {
          if (completesFile(req, comic.book, comic.part)) markReceived(comic.book.file_hash_md5);
        } else if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(`[livres] Envoi du livre #${id} interrompu :`, error);
      });
      return;
    }

    const { book: sent, stream } = await openEpub(booksDir, findBook);
    res.set({ ...headers, ETag: versionTag(sent), 'Content-Length': String(sent.file_size) });
    if (req.fresh || req.method === 'HEAD') {
      stream.destroy();
      if (req.fresh) res.removeHeader('Content-Length');
      res.status(req.fresh ? 304 : 200).end();
      return;
    }
    pipeline(stream, res, (error) => {
      if (!error) markReceived(sent.file_hash_md5);
      else if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(`[livres] Envoi du livre #${id} interrompu :`, error);
    });
  });

  const findComic = (req: Request): BookRecord => {
    const book = books.findById(userId(req), bookId(req));
    if (!book) throw new HttpError(404, 'book.notFound');
    if (book.format !== 'cbz') throw new HttpError(404, 'book.pageNotFound');
    return book;
  };

  router.get('/:id/pages', async (req, res) => {
    const count = await countPages(books, booksDir, findComic(req));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ count });
  });

  /** Une page d'une bande dessinée, numérotée à partir de 1. */
  router.get('/:id/pages/:page', async (req, res) => {
    const book = findComic(req);
    const raw = req.params['page'];
    if (!/^[1-9]\d{0,4}$/.test(raw)) throw new HttpError(404, 'book.pageNotFound');
    // Les corrections de la fiche ne changent pas les pages : l'empreinte du fichier reçu suffit à les désigner.
    const etag = `"${books.findOriginalMd5(book.book_id) ?? book.file_hash_md5}-${raw}"`;
    const cache = { ETag: etag, 'Cache-Control': 'private, no-cache' };
    if (req.headers['if-none-match'] === etag) {
      res.status(304).set(cache).end();
      return;
    }
    const page = await openPage(books, booksDir, book, Number(raw));
    res.set({
      ...cache,
      'Content-Type': page.type,
      'Content-Length': String(page.size),
      'Content-Security-Policy': PAGE_POLICY,
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (req.method === 'HEAD') {
      page.stream.destroy();
      res.end();
      return;
    }
    pipeline(page.stream, res, (error) => {
      if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(`[livres] Envoi d'une page du livre #${book.id} interrompu :`, error);
    });
  });

  /** Position du web et dernière position des liseuses : le lecteur choisit d'où reprendre. */
  router.get('/:id/progress', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const book = books.findById(owner, id);
    if (!book) throw new HttpError(404, 'book.notFound');
    const device = progress.devicePosition(owner, id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      web: progress.findWeb(owner, id) ?? null,
      device: device
        ? {
            percentage: device.percentage,
            device: device.device,
            updated_at: device.updated_at,
            ...(book.format === 'cbz' ? { page: parsePage(device.progress) } : { progress: device.progress, text: device.text }),
          }
        : null,
    });
  });

  router.put('/:id/progress', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const book = books.findById(owner, id);
    if (!book) throw new HttpError(404, 'book.notFound');
    let position: Pick<WebProgress, 'percentage' | 'locator'> & { age: number };
    if (book.format === 'cbz') {
      const { locator, ...sent } = parseWith(comicPositionSchema, req.body);
      position = { ...sent, percentage: locator.page / locator.pages, locator };
    } else {
      position = parseWith(positionSchema, req.body);
    }
    const { age: elapsed, ...entry } = position;
    const updatedAt = Math.floor(now() / 1000) - elapsed;
    if (!progress.recordWeb(owner, id, { ...entry, updated_at: updatedAt }, elapsed > 0)) {
      throw new HttpError(404, 'book.notFound');
    }
    res.json({ updated_at: updatedAt });
  });

  return router;
}
