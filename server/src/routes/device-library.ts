import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { RequestHandler, Router } from 'express';
import { z } from 'zod';
import { md5String } from '../epub/hash.js';
import { BOOK_FORMATS } from '../formats.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import { skipRequestLog } from '../opds/request-log.js';
import { coverMimeType } from '../opds/xml.js';
import type { BooksRepo } from '../repos/books.js';
import { LIBRARY_SORTS, type DeviceLibraryRepo } from '../repos/device-library.js';
import type { ShelvesRepo } from '../repos/shelves.js';
import { bookId, userId } from './books.js';
import { countUpload, createDeviceRouter, currentUserId, epochSeconds, type DeviceRouterDeps } from './device.js';

const browseSchema = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(30),
  q: z.string().max(200).optional(),
  series: z.string().max(500).optional(),
  shelf: z.coerce.number().int().min(1).optional(),
  format: z.enum(BOOK_FORMATS).optional(),
  sort: z.enum(LIBRARY_SORTS).optional(),
});

export interface DeviceLibraryRouterDeps extends DeviceRouterDeps {
  library: DeviceLibraryRepo;
  books: BooksRepo;
  shelves: ShelvesRepo;
  coversDir: string;
}

/** Toute la bibliothèque du compte, et la demande d'un livre, sous `/device/library`. Contrat : `docs/COMPANION.md`. */
export function createDeviceLibraryRouter({ library, books, shelves, coversDir, ...deps }: DeviceLibraryRouterDeps): Router {
  return createDeviceRouter(deps, 'device.httpsRequired', (router) => {
    const count = countUpload(deps.uploadLimiter, 'device.tooMany');

    /** Change avec l'image, sans la relire. Une empreinte : la date de l'image trahirait un livre déjà présent chez un autre compte. */
    async function coverTag(coverPath: string): Promise<string | null> {
      const found = await stat(path.join(coversDir, coverPath)).catch(() => null);
      return found?.isFile() ? md5String(`${coverPath}:${found.size}:${found.mtimeMs}`).slice(0, 16) : null;
    }

    router.get('/', count, async (req, res) => {
      const query = Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== ''));
      const { page, per_page: perPage, ...filters } = parseWith(browseSchema, query);
      const found = library.browse(userId(req), req.deviceTokenId ?? null, { ...filters, page, perPage });
      if (!found) throw new HttpError(404, 'shelf.notFound');
      const items = await Promise.all(
        found.items.map(async (book) => ({
          id: book.id,
          title: book.title,
          authors: book.authors.map(({ name }) => name),
          series: book.series,
          series_index: book.series_index,
          format: book.format,
          language: book.language,
          size: book.file_size,
          added_at: epochSeconds(book.added_at),
          status: book.status,
          rating: book.rating,
          cover: book.cover_path === null ? null : await coverTag(book.cover_path),
          requested: book.requested,
          on_device: book.on_device,
        })),
      );
      res.json({ format: 1, total: found.total, page, per_page: perPage, books: items });
    });

    router.get('/series', count, (req, res) => {
      res.json({ format: 1, series: library.series(userId(req)).map(({ series, count: total }) => ({ name: series, count: total })) });
    });

    router.get('/shelves', count, (req, res) => {
      res.json({ format: 1, shelves: shelves.list(userId(req)).map(({ id, name, book_count: total }) => ({ id, name, count: total })) });
    });

    router.get('/:id/cover', async (req, res, next) => {
      const book = books.findById(userId(req), bookId(req));
      const tag = book?.cover_path ? await coverTag(book.cover_path) : null;
      if (!book?.cover_path || tag === null) throw new HttpError(404, 'book.coverNotFound');
      skipRequestLog(res); // Une page en demande trente : elles noieraient le journal.
      // `sendFile` ignorerait `If-None-Match` pour un client qui envoie aussi `Cache-Control: no-cache`.
      if (req.get('if-none-match') === `"${tag}"`) {
        res.status(304).set({ ETag: `"${tag}"`, 'Cache-Control': 'private, no-cache' }).end();
        return;
      }
      res.sendFile(
        book.cover_path,
        { root: coversDir, etag: false, lastModified: false, cacheControl: false, headers: { ETag: `"${tag}"`, 'Cache-Control': 'private, no-cache', 'Content-Type': coverMimeType(book.cover_path) } },
        (error) => {
          if (error) next(error);
        },
      );
    });

    const ask = (requested: boolean): RequestHandler => (req, res) => {
      const owner = currentUserId(req, deps.users);
      const done = library[requested ? 'request' : 'withdraw'](owner, bookId(req), req.deviceTokenId ?? null);
      if (!done) throw new HttpError(404, 'book.notFound');
      res.json({ format: 1, requested });
    };
    router.route('/:id/request').put(count, ask(true)).delete(count, ask(false));
  });
}
