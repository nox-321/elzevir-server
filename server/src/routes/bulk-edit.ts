import { Router } from 'express';
import { z } from 'zod';
import { normalizeLanguage, splitAuthorName } from '../epub/normalize.js';
import { issueKey } from '../i18n/text.js';
import { parseWith } from '../lib/validate.js';
import type { BulkEditor } from '../library/bulk-edit.js';
import { tagList, userId } from './books.js';

const MAX_BOOKS = 5_000;

const name = z.string().trim().min(1).max(200);

const startSchema = z.strictObject({
  ids: z.array(z.number().int().positive()).min(1).max(MAX_BOOKS),
  changes: z
    .strictObject({
      authors: z.array(name).min(1).max(30).transform((names) => names.map((author) => splitAuthorName(author))),
      series: name.nullable(),
      language: z
        .string()
        .trim()
        .max(35)
        .refine((value) => normalizeLanguage(value) !== null, { message: issueKey('validation.language') })
        .transform((value) => normalizeLanguage(value))
        .nullable(),
      add_tags: tagList,
      remove_tags: tagList,
    })
    .partial()
    .refine((changes) => Object.values(changes).some((value) => value !== undefined && !(Array.isArray(value) && value.length === 0)), {
      message: issueKey('validation.nothingToChange'),
    }),
});

/** Correction de plusieurs livres du compte connecté : `/api/bulk-edit`. */
export function createBulkEditRouter({ editor }: { editor: BulkEditor }): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (req, res) => {
    res.json({ edit: editor.overview(userId(req)) });
  });

  router.post('/', (req, res) => {
    const { ids, changes } = parseWith(startSchema, req.body);
    editor.start(userId(req), ids, changes);
    res.status(202).json({ edit: editor.overview(userId(req)) });
  });

  router.post('/resume', (req, res) => {
    editor.resume(userId(req));
    res.status(202).json({ edit: editor.overview(userId(req)) });
  });

  router.post('/stop', (req, res) => {
    editor.stop(userId(req));
    res.json({ edit: editor.overview(userId(req)) });
  });

  router.delete('/', (req, res) => {
    editor.forget(userId(req));
    res.status(204).end();
  });

  return router;
}
