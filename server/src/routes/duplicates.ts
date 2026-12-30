import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { countPages } from '../cbz/pages.js';
import { issueKey } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import { sameContent } from '../library/content.js';
import type { AnnotationsRepo } from '../repos/annotations.js';
import type { BookRecord, BooksRepo } from '../repos/books.js';
import { DuplicatesRepo } from '../repos/duplicates.js';
import type { ProgressRepo } from '../repos/progress.js';
import type { ShelvesRepo } from '../repos/shelves.js';
import type { StatisticsRepo } from '../repos/statistics.js';
import { toPublicBook, toPublicProgress, userId } from './books.js';
import { noStore } from './reading-journal.js';

export interface DuplicatesRouterDeps {
  duplicates: DuplicatesRepo;
  books: BooksRepo;
  shelves: ShelvesRepo;
  progress: ProgressRepo;
  annotations: AnnotationsRepo;
  statistics: StatisticsRepo;
  booksDir: string;
}

const id = z.number().int().positive();
const uniqueIds = (min: number) =>
  z
    .array(id)
    .min(min)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length, { message: issueKey('validation.uniqueIds') });
const mergeSchema = z.strictObject({ keep: id, remove: uniqueIds(1) });
const dismissSchema = z.strictObject({ books: uniqueIds(2) });

/** Livres en double du compte connecté : `/api/duplicates`. */
export function createDuplicatesRouter({ duplicates, books, shelves, progress, annotations, statistics, booksDir }: DuplicatesRouterDeps): Router {
  const router = Router();
  router.use(noStore);

  /** De quoi choisir le livre à garder. */
  router.get('/', (req, res) => {
    const owner = userId(req);
    const groups = duplicates.list(owner);
    const ids = groups.flatMap(({ books: found }) => found.map((book) => book.id));
    if (ids.length === 0) {
      res.json([]);
      return;
    }
    const shelvesMap = shelves.mapShelvesByBookIds(owner, ids);
    const progressMap = progress.mapByBookIds(owner, ids);
    const present = books.listPresent(owner, ids);
    const highlights = annotations.countByBook(owner);
    const seconds = statistics.secondsByBook(owner);
    const describe = (book: BookRecord) => ({
      ...toPublicBook(book, shelvesMap.get(book.id) ?? []),
      progress: toPublicProgress(progressMap.get(book.id)),
      on_device: present.has(book.id),
      highlights: highlights.get(book.id) ?? 0,
      reading_seconds: seconds.get(book.id) ?? 0,
      can_remove: DuplicatesRepo.canRemove(book),
    });
    res.json(groups.map(({ reasons, books: found, clusters }) => ({ reasons, books: found.map((book) => ({ ...describe(book), cluster: clusters.get(book.id) })) })));
  });

  router.get('/count', (req, res) => {
    res.json({ count: duplicates.countBooks(userId(req)) });
  });

  router.post('/merge', async (req, res) => {
    const owner = userId(req);
    const { keep, remove } = parseWith(mergeSchema, req.body);
    const find = (bookId: number): BookRecord => {
      const book = books.findById(owner, bookId);
      if (!book) throw new HttpError(409, 'duplicates.stale');
      return book;
    };
    // Les fichiers se comparent avant la transaction, qui revérifie tout le reste.
    const kept = find(keep);
    const file = (book: BookRecord) => path.join(booksDir, book.file_path);
    const others = [];
    for (const other of remove.map(find)) others.push({ id: other.id, sameText: await sameContent(file(kept), file(other)) });
    const pages = kept.format === 'cbz' ? await countPages(books, booksDir, kept).catch(() => null) : null;
    duplicates.merge(owner, keep, others, pages);
    process.stdout.write(`[livres] Doublons fusionnés par « ${req.user?.username} » : ${remove.length} livre(s) mis à la corbeille.\n`);
    res.json(toPublicBook(find(keep), shelves.mapShelvesByBookIds(owner, [keep]).get(keep) ?? []));
  });

  router.post('/dismiss', (req, res) => {
    duplicates.dismiss(userId(req), parseWith(dismissSchema, req.body).books);
    res.status(204).end();
  });

  return router;
}
