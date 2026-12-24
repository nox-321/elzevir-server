import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import type { AttemptLimiter } from '../auth/bruteforce.js';
import type { EnrichService } from '../enrich/service.js';
import { ENRICH_SOURCES } from '../enrich/types.js';
import { serializeBook } from '../epub/edit.js';
import type { EpubContext } from '../epub/types.js';
import { atomicWriteFile, removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { BookRecord, BooksRepo } from '../repos/books.js';
import { bookId, userId } from './books.js';

const enrichSchema = z.strictObject({ refresh: z.boolean().default(false) });
const coverSchema = z.strictObject({ source: z.enum(ENRICH_SOURCES) });

const COVER_TYPES = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' } as const;

export interface EnrichRouterDeps {
  books: BooksRepo;
  epub: EpubContext;
  enrich: EnrichService;
  limiter: AttemptLimiter;
}

/** Propositions d'enrichissement, pour qui peut modifier la fiche ; seule la route de couverture écrit, les champs passent par `PATCH /api/books/:id`. */
export function createEnrichRouter({ books, epub, enrich, limiter }: EnrichRouterDeps): Router {
  const router = Router();

  /** Ces sources décrivent des livres : elles se trompent trop souvent d'album pour une bande dessinée. */
  function findBook(owner: number, id: number): BookRecord {
    const book = books.requireEditable(owner, id);
    if (book.format === 'cbz') throw new HttpError(409, 'enrich.cbz');
    return book;
  }

  function findBookWithoutCover(owner: number, id: number): BookRecord {
    const book = findBook(owner, id);
    if (book.cover_path !== null) throw new HttpError(409, 'enrich.hasCover');
    return book;
  }

  /** Compte une demande qui sort vers les sources. */
  function countCall(owner: number): void {
    const key = String(owner);
    const retryAfter = limiter.retryAfterSeconds(key);
    if (retryAfter > 0) throw new HttpError(429, 'enrich.tooMany', { retryAfter });
    limiter.recordFailure(key);
  }

  router.post('/:id/enrich', async (req, res) => {
    const owner = userId(req);
    const book = findBook(owner, bookId(req));
    const { refresh } = parseWith(enrichSchema, req.body ?? {});
    if (enrich.needsNetwork(owner, book, refresh)) countCall(owner);
    res.json(await enrich.enrich(owner, book, refresh));
  });

  /** Aperçu : la page ne peut pas charger l'image chez la source (CSP), et l'adresse de l'utilisateur n'y est pas envoyée. */
  router.get('/:id/enrich/cover', async (req, res) => {
    const owner = userId(req);
    const { source } = parseWith(coverSchema, req.query);
    const book = findBookWithoutCover(owner, bookId(req));
    countCall(owner);
    const cover = await enrich.downloadCover(owner, book.id, source);
    res.set({ 'Content-Type': COVER_TYPES[cover.extension], 'Cache-Control': 'private, max-age=600' }).send(cover.data);
  });

  router.post('/:id/enrich/cover', async (req, res) => {
    const owner = userId(req);
    const { source } = parseWith(coverSchema, req.body);
    const book = findBookWithoutCover(owner, bookId(req));
    countCall(owner);
    const cover = await enrich.downloadCover(owner, book.id, source);
    await serializeBook(book, async () => {
      findBookWithoutCover(owner, book.id);
      const temp = path.join(epub.tmpDir, randomUUID());
      try {
        await atomicWriteFile(temp, cover.data);
        const added = books.addMissingCover(owner, book.id, {
          extension: cover.extension,
          commitFile: (fileName) => renameSync(temp, path.join(epub.coversDir, fileName)),
        });
        if (!added) throw new HttpError(404, 'book.notFound');
      } finally {
        await removeQuiet(temp);
      }
    });
    res.status(204).end();
  });

  return router;
}
