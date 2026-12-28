import { Router } from 'express';
import { z } from 'zod';
import { parseWith } from '../lib/validate.js';
import type { BooksRepo } from '../repos/books.js';
import type { SeriesGapsRepo } from '../repos/series-gaps.js';
import { userId } from './books.js';

const ignoreSchema = z.strictObject({ series: z.string().min(1).max(200), ignored: z.boolean() });

/** Séries du compte connecté, avec leurs tomes manquants : `/api/series`. */
export function createSeriesRouter({ books, gaps }: { books: BooksRepo; gaps: SeriesGapsRepo }): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const owner = userId(req);
    const found = gaps.list(owner);
    res.json(books.listSeries(owner).map((item) => ({ ...item, ...(found.get(item.series) ?? { missing: [], ignored: false }) })));
  });

  router.put('/gaps', (req, res) => {
    const { series, ignored } = parseWith(ignoreSchema, req.body);
    gaps.setIgnored(userId(req), series, ignored);
    res.status(204).end();
  });

  return router;
}
