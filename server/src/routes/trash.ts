import { Router, type Request } from 'express';
import { requireAdmin } from '../auth/session.js';
import { HttpError } from '../lib/errors.js';
import type { BooksRepo } from '../repos/books.js';
import { purgeBook, purgeExpiredBooks, type PurgeDeps } from '../trash.js';

function userId(req: Request): number {
  if (!req.user) throw new HttpError(401, 'auth.required');
  return req.user.id;
}

function parseBookId(req: Request): number {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'book.notFound');
  return id;
}

export interface TrashRouterDeps {
  books: BooksRepo;
  purgeDeps: PurgeDeps;
  retentionDays: number;
}

export function createTrashRouter({ books, purgeDeps, retentionDays }: TrashRouterDeps): Router {
  const router = Router();

  router.get('/', (req, res) => {
    res.json(books.listTrash(userId(req), retentionDays));
  });

  router.post('/purge', requireAdmin, (_req, res) => {
    const purged = purgeExpiredBooks(purgeDeps, retentionDays);
    res.json({ purged });
  });

  router.delete('/:id', requireAdmin, (req, res) => {
    const owner = userId(req);
    const id = parseBookId(req);
    if (!books.isInTrash(owner, id) && books.findById(owner, id)) {
      throw new HttpError(409, 'book.notInTrash');
    }
    purgeBook(purgeDeps, { id, ownerId: owner });
    res.status(204).end();
  });

  return router;
}
