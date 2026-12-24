import { Router, type Request } from 'express';
import { z } from 'zod';
import type { PlainKey } from '../i18n/messages.js';
import { issueKey } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { ShelvesRepo } from '../repos/shelves.js';
import { toPublicBook } from './books.js';

function userId(req: Request): number {
  if (!req.user) throw new HttpError(401, 'auth.required');
  return req.user.id;
}

function parseIdParam(raw: string | string[] | undefined, notFound: PlainKey): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, notFound);
  return id;
}

const createShelfSchema = z.strictObject({
  name: z.string().trim().min(1, issueKey('validation.shelfNameEmpty')).max(60, issueKey('validation.shelfNameTooLong')),
});

const patchShelfSchema = z
  .strictObject({
    name: z.string().trim().min(1, issueKey('validation.shelfNameEmpty')).max(60, issueKey('validation.shelfNameTooLong')),
    position: z.number().int().min(0).max(1_000_000),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: issueKey('validation.nothingToChange') });

const addBookSchema = z.strictObject({
  book_id: z.number().int().min(1),
});

const orderBooksSchema = z.strictObject({
  book_ids: z
    .array(z.number().int().min(1))
    .refine((ids) => new Set(ids).size === ids.length, { message: issueKey('validation.uniqueIds') }),
});

export interface ShelvesRouterDeps {
  shelves: ShelvesRepo;
}

export function createShelvesRouter({ shelves }: ShelvesRouterDeps): Router {
  const router = Router();

  router.get('/', (req, res) => {
    res.json(shelves.list(userId(req)));
  });

  router.post('/', (req, res) => {
    const { name } = parseWith(createShelfSchema, req.body);
    const created = shelves.create(userId(req), name);
    res.status(201).json(created);
  });

  router.patch('/:id', (req, res) => {
    const id = parseIdParam(req.params['id'], 'shelf.notFound');
    const input = parseWith(patchShelfSchema, req.body);
    const patch = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.position !== undefined ? { position: input.position } : {}),
    };
    const updated = shelves.update(userId(req), id, patch);
    if (!updated) throw new HttpError(404, 'shelf.notFound');
    res.json(updated);
  });

  router.delete('/:id', (req, res) => {
    const id = parseIdParam(req.params['id'], 'shelf.notFound');
    if (!shelves.delete(userId(req), id)) throw new HttpError(404, 'shelf.notFound');
    res.status(204).end();
  });

  router.get('/:id/books', (req, res) => {
    const owner = userId(req);
    const id = parseIdParam(req.params['id'], 'shelf.notFound');
    const items = shelves.listBooks(owner, id);
    if (!items) throw new HttpError(404, 'shelf.notFound');
    const shelvesMap = shelves.mapShelvesByBookIds(
      owner,
      items.map((book) => book.id),
    );
    res.json(items.map((book) => toPublicBook(book, shelvesMap.get(book.id) ?? [])));
  });

  router.post('/:id/books', (req, res) => {
    const owner = userId(req);
    const id = parseIdParam(req.params['id'], 'shelf.notFound');
    const { book_id: bookId } = parseWith(addBookSchema, req.body);
    if (!shelves.addBook(owner, id, bookId)) {
      throw new HttpError(404, 'shelf.orBookNotFound');
    }
    res.status(204).end();
  });

  router.delete('/:id/books/:bookId', (req, res) => {
    const owner = userId(req);
    const id = parseIdParam(req.params['id'], 'shelf.notFound');
    const bookId = parseIdParam(req.params['bookId'], 'book.notFound');
    if (!shelves.removeBook(owner, id, bookId)) throw new HttpError(404, 'shelf.notFound');
    res.status(204).end();
  });

  router.put('/:id/order', (req, res) => {
    const owner = userId(req);
    const id = parseIdParam(req.params['id'], 'shelf.notFound');
    const { book_ids: bookIds } = parseWith(orderBooksSchema, req.body);
    const outcome = shelves.reorderBooks(owner, id, bookIds);
    if (outcome === 'not_found') throw new HttpError(404, 'shelf.notFound');
    if (outcome === 'invalid_books') {
      throw new HttpError(404, 'shelf.booksNotFound');
    }
    res.status(204).end();
  });

  return router;
}
