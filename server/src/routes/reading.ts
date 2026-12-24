import { Router } from 'express';
import { z } from 'zod';
import { issueKey } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { BooksRepo } from '../repos/books.js';
import type { ProgressRepo } from '../repos/progress.js';
import { bookId, userId } from './books.js';

export interface ReadingRouterDeps {
  books: BooksRepo;
  progress: ProgressRepo;
  booksDir: string;
  /** Horloge en millisecondes. */
  now?: () => number;
}

const positionSchema = z.strictObject({
  percentage: z.number().min(0).max(1),
  locator: z.strictObject({
    href: z.string().max(2_000),
    progression: z.number().min(0).max(1),
    cfi: z.string().max(2_000).regex(/^epubcfi\(.+\)$/, { message: issueKey('validation.cfi') }),
  }),
});

/** Lecteur web : le fichier EPUB et la position de lecture. */
export function createReadingRouter({ books, progress, booksDir, now = Date.now }: ReadingRouterDeps): Router {
  const router = Router();

  // Le fichier part tel quel : rien n'en est extrait ni affiché par le serveur.
  router.get('/:id/file', (req, res, next) => {
    const book = books.findById(userId(req), bookId(req));
    if (!book) throw new HttpError(404, 'book.notFound');
    const headers = {
      'Content-Type': 'application/epub+zip',
      'Content-Disposition': 'attachment',
      'Cache-Control': 'private, no-cache',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    res.sendFile(book.file_path, { root: booksDir, headers }, (error) => {
      if (error) {
        next(error);
        return;
      }
      if (req.method !== 'GET' || res.statusCode !== 200) return;
      try {
        books.markReceived(userId(req), book.file_hash_md5);
      } catch (failure) {
        console.error(`[livres] Livre #${book.id} téléchargé, mais non noté comme tel :`, failure);
      }
    });
  });

  /** Position du web et dernière position des liseuses : le lecteur choisit d'où reprendre. */
  router.get('/:id/progress', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    if (!books.findById(owner, id)) throw new HttpError(404, 'book.notFound');
    const device = progress.findForBook(owner, id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      web: progress.findWeb(owner, id) ?? null,
      device: device ? { percentage: device.percentage, device: device.device, updated_at: device.updated_at } : null,
    });
  });

  router.put('/:id/progress', (req, res) => {
    const position = parseWith(positionSchema, req.body);
    const updatedAt = Math.floor(now() / 1000);
    if (!progress.recordWeb(userId(req), bookId(req), { ...position, updated_at: updatedAt })) {
      throw new HttpError(404, 'book.notFound');
    }
    res.json({ updated_at: updatedAt });
  });

  return router;
}
