import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import { siteUuid, type AnnotationsRepo } from '../repos/annotations.js';
import type { BookRecord, BooksRepo } from '../repos/books.js';
import { CHANGE_RESULTS, type HighlightsRepo } from '../repos/highlights.js';
import { bookId, userId } from './books.js';
import { countUpload, createDeviceRouter, currentUserId, readDeviceId, requireJson, type DeviceRouterDeps } from './device.js';
import { envelope, noStore, text } from './reading-journal.js';

const MAX_TEXT = 20_000;
/** Couleurs de KOReader : les seules qu'une liseuse sait afficher. */
const COLORS = ['red', 'orange', 'yellow', 'green', 'olive', 'cyan', 'blue', 'purple', 'gray'] as const;

const passage = text(MAX_TEXT).refine((value) => value !== null);
const pointer = z.string().min(1).max(2_000).regex(/^\/body\//).nullable();

const createSchema = z
  .strictObject({
    cfi: z.string().max(2_000).regex(/^epubcfi\(.+\)$/),
    pos0: pointer,
    pos1: pointer,
    section: z.number().int().min(1).max(100_000),
    fraction: z.number().min(0).max(1),
    text: passage,
    note: text(MAX_TEXT),
    color: z.enum(COLORS),
    chapter: text(500),
  })
  .refine(({ pos0, pos1 }) => (pos0 === null) === (pos1 === null));

/** Seuls les champs donnés changent. */
const updateSchema = z.strictObject({ note: text(MAX_TEXT), color: z.enum(COLORS) }).partial();

export interface HighlightsRouterDeps {
  books: BooksRepo;
  annotations: AnnotationsRepo;
  highlights: HighlightsRepo;
}

/** Surlignages d'un livre dans le lecteur web, ceux des liseuses compris : `/api/books/:id/highlights`. */
export function createHighlightsRouter({ books, annotations, highlights }: HighlightsRouterDeps): Router {
  const router = Router();

  const findBook = (req: Request): BookRecord => {
    const book = books.findById(userId(req), bookId(req));
    if (!book || book.deleted_at !== null) throw new HttpError(404, 'book.notFound');
    return book;
  };
  const items = (req: Request) => annotations.list(userId(req), { bookId: bookId(req) }).items;

  router.get('/:id/highlights', noStore, (req, res) => {
    findBook(req);
    res.json({ items: items(req) });
  });

  router.post('/:id/highlights', noStore, (req, res) => {
    const book = findBook(req);
    if (book.format !== 'epub') throw new HttpError(404, 'book.notFound');
    const { text: quote, ...values } = parseWith(createSchema, req.body);
    const { uuid } = highlights.add(userId(req), book.book_id, { ...values, text: quote! }, Math.floor(Date.now() / 1000));
    res.status(201).json(items(req).find(({ id }) => siteUuid(id) === uuid));
  });

  router
    .route('/:id/highlights/:highlight')
    .all(noStore)
    .patch((req, res) => {
      const book = findBook(req);
      const { note, color } = parseWith(updateSchema, req.body);
      const values = { ...(Object.hasOwn(req.body as object, 'note') && { note }), color };
      const id = req.params.highlight;
      const uuid = siteUuid(id);
      const done = uuid === null ? annotations.edit(userId(req), book.id, id, values) : highlights.update(userId(req), book.book_id, uuid, values);
      if (!done) throw new HttpError(404, 'annotations.notFound');
      res.json({ items: items(req) });
    })
    .delete((req, res) => {
      const book = findBook(req);
      const id = req.params.highlight;
      const uuid = siteUuid(id);
      const done = uuid === null ? annotations.edit(userId(req), book.id, id, null) : highlights.remove(userId(req), book.book_id, uuid, Math.floor(Date.now() / 1000));
      if (!done) throw new HttpError(404, 'annotations.notFound');
      res.json({ items: items(req) });
    });

  return router;
}

const appliedSchema = z.strictObject({
  format: envelope.format,
  device_id: envelope.device_id.optional(),
  changes: z.array(z.strictObject({ change: z.string().min(1).max(64), result: z.enum(CHANGE_RESULTS) })).max(5_000),
});

/** Ce qu'une liseuse doit encore faire des surlignages du site, et son compte rendu, sous `/device/highlights`. Contrat : `docs/COMPANION.md`. */
export function createDeviceHighlightsRouter({ highlights, ...deps }: DeviceRouterDeps & { highlights: HighlightsRepo }): Router {
  return createDeviceRouter(deps, 'device.httpsRequired', (router) => {
    const count = countUpload(deps.uploadLimiter, 'device.tooMany');

    router.get('/', count, (req, res) => {
      const owner = userId(req);
      const deviceId = readDeviceId(req, deps.access, req.query['device_id']);
      const enabled = deps.users.findById(owner)?.highlights_to_device === 1;
      res.json({ format: 1, enabled, books: enabled ? highlights.changesFor(owner, deviceId) : [] });
    });

    router.post('/applied', count, requireJson, express.json({ limit: '1mb' }), (req, res) => {
      const { device_id: sent, changes } = parseWith(appliedSchema, req.body);
      highlights.report(currentUserId(req, deps.users), readDeviceId(req, deps.access, sent), changes);
      res.json({ format: 1, received: changes.length });
    });
  });
}
