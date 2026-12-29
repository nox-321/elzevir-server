import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { errorLanguage } from '../i18n/request.js';
import type { LanguageCode } from '../i18n/languages.js';
import { issueKey, msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { escapeMarkdown, markdownLines } from '../lib/markdown.js';
import { slugify } from '../lib/slug.js';
import { parseWith } from '../lib/validate.js';
import type { AnnotationsRepo, PlacedAnnotation } from '../repos/annotations.js';
import type { BooksRepo } from '../repos/books.js';
import type { StatisticsRepo } from '../repos/statistics.js';
import { userId } from './books.js';
import { countUpload, createDeviceRouter, currentUserId, requireJson, type DeviceRouterDeps } from './device.js';

const MAX_BODY = '4mb';
const MAX_BOOKS = 1_000;
const MAX_ANNOTATIONS = 5_000;
const MAX_DAYS = 10_000;
const PAGE_SIZE = 100;
const FIRST_DAY = '2007-01-01';

export const hash = z
  .string()
  .regex(/^[0-9a-f]{32}$/i, { message: issueKey('inventory.hash') })
  .transform((value) => value.toLowerCase());

export const envelope = {
  format: z.literal(1),
  device_id: z.string().regex(/^[0-9a-f]{32}$/i, { message: issueKey('device.id') }),
};

/** Vrai pour un jour du calendrier : `2026-02-30` a la bonne forme mais n'existe pas. */
function isDay(value: string): boolean {
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

export const text = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    // Un demi-caractère ne s'enregistre pas en UTF-8 ; un caractère de contrôle ne s'affiche pas.
    .transform((value) => value?.replace(/\p{Surrogate}/gu, '\ufffd').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() || null);

const annotationsSchema = z.strictObject({
  ...envelope,
  books: z
    .array(
      z.strictObject({
        book: hash,
        state: hash,
        annotations: z
          .array(
            z.strictObject({
              text: text(20_000),
              note: text(20_000),
              chapter: text(500),
              page: text(20),
              created_at: z
                .string()
                .regex(/^\d{4}-\d{2}-\d{2} ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/, { message: issueKey('annotations.date') })
                .refine((value) => isDay(value.slice(0, 10)), { message: issueKey('annotations.date') })
                .nullish()
                .transform((value) => value ?? null),
              // Depuis le module 1.6.1 : de quoi le retrouver dans le livre, et l'identifiant de celui du site dont il est la copie.
              pos0: text(2_000),
              pos1: text(2_000),
              color: text(20),
              drawer: text(20),
              id: text(64),
            }),
          )
          .max(MAX_ANNOTATIONS),
      }),
    )
    .max(MAX_BOOKS),
});

const statisticsSchema = z.strictObject({
  ...envelope,
  books: z
    .array(
      z.strictObject({
        book: hash,
        state: hash,
        days: z
          .array(
            z.tuple([
              z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: issueKey('statistics.day') }).refine(isDay, { message: issueKey('statistics.day') }),
              z.number().int().min(0).max(86_400),
              z.number().int().min(0).max(100_000),
            ]),
          )
          .max(MAX_DAYS),
      }),
    )
    .max(MAX_BOOKS),
});

export interface DeviceJournalDeps extends DeviceRouterDeps {
  annotations: AnnotationsRepo;
  statistics: StatisticsRepo;
}

/** Surlignages et notes d'une liseuse, sous `/device/annotations`. */
export function createDeviceAnnotationsRouter({ annotations, ...deps }: Omit<DeviceJournalDeps, 'statistics'>): Router {
  return createDeviceRouter(deps, 'journal.httpsRequired', (router) => {
    router.put('/', countUpload(deps.uploadLimiter, 'journal.tooMany'), requireJson, express.json({ limit: MAX_BODY }), (req, res) => {
      const { device_id: deviceId, books } = parseWith(annotationsSchema, req.body);
      const owner = currentUserId(req, deps.users);
      const kept = books.map((book) => ({ ...book, annotations: book.annotations.filter((item) => item.text !== null || item.note !== null) }));
      const ignored = annotations.replace(owner, deviceId.toLowerCase(), kept, Math.floor(Date.now() / 1000));
      res.json({ received: books.length - ignored.length, ignored });
    });
  });
}

/** Temps de lecture mesuré par une liseuse, sous `/device/statistics`. */
export function createDeviceStatisticsRouter({ statistics, ...deps }: Omit<DeviceJournalDeps, 'annotations'>): Router {
  return createDeviceRouter(deps, 'journal.httpsRequired', (router) => {
    router.put('/', countUpload(deps.uploadLimiter, 'journal.tooMany'), requireJson, express.json({ limit: MAX_BODY }), (req, res) => {
      const { device_id: deviceId, books } = parseWith(statisticsSchema, req.body);
      const owner = currentUserId(req, deps.users);
      // Une horloge déréglée ne doit pas bloquer les envois suivants : ces jours sont laissés de côté, sans refus. Une
      // liseuse peut avoir jusqu'à 14 heures d'avance sur UTC.
      const lastDay = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const kept = books.map(({ book, state, days }) => ({
        book,
        state,
        days: days.filter(([day]) => day >= FIRST_DAY && day <= lastDay).map(([day, seconds, pages]) => ({ day, seconds, pages })),
      }));
      statistics.record(owner, deviceId.toLowerCase(), kept);
      res.json({ received: books.length });
    });
  });
}

const id = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const filterSchema = z.object({ q: z.string().max(200).optional(), book: id.optional() });
const pageSchema = filterSchema.extend({
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(PAGE_SIZE).default(PAGE_SIZE),
});

export interface AnnotationsRouterDeps {
  annotations: AnnotationsRepo;
  books: BooksRepo;
  defaultLanguage: LanguageCode;
}

/** Citations du compte, pour le web : `/api/annotations`. */
export function createAnnotationsRouter({ annotations, books, defaultLanguage }: AnnotationsRouterDeps): Router {
  const router = Router();
  router.use(noStore);

  function find(req: Request, { q, book }: z.infer<typeof filterSchema>) {
    const owner = userId(req);
    const only = book === undefined ? undefined : books.findById(owner, book);
    if (book !== undefined && (!only || only.deleted_at !== null)) throw new HttpError(404, 'book.notFound');
    return { ...annotations.list(owner, { bookId: book, query: q }), only };
  }

  router.get('/', (req, res) => {
    const { offset, limit, ...filter } = parseWith(pageSchema, req.query);
    const { items, books: found, only } = find(req, filter);
    // Les positions ne servent qu'au lecteur.
    const page = items.slice(offset, offset + limit).map(({ cfi: _cfi, pos0: _pos0, pos1: _pos1, ...item }: PlacedAnnotation) => item);
    const shown = new Set(page.map((item) => item.book_id));
    res.json({
      total: items.length,
      items: page,
      books: found.filter((book) => shown.has(book.id)),
      // Titre du livre demandé, même s'il n'a aucune citation.
      book: only ? { id: only.id, title: only.title } : null,
    });
  });

  router.get('/export', (req, res) => {
    const { items, books: found, only } = find(req, parseWith(filterSchema, req.query));
    const language = errorLanguage(req, defaultLanguage);
    const blocks = [`# ${msg('annotations.title')(language)}`];
    for (const book of found) {
      blocks.push(`## ${escapeMarkdown(book.title)}`);
      if (book.authors.length > 0) blocks.push(book.authors.map(({ name }) => escapeMarkdown(name)).join(', '));
      let chapter: string | null = null;
      for (const item of items) {
        if (item.book_id !== book.id) continue;
        if (item.chapter !== null && item.chapter !== chapter) blocks.push(`### ${escapeMarkdown(item.chapter)}`);
        chapter = item.chapter;
        if (item.text !== null) blocks.push(markdownLines(item.text).map((line) => `> ${line}`).join('\n>\n'));
        if (item.note !== null) blocks.push(`${msg('annotations.note')(language)} ${markdownLines(item.note).join('\n\n')}`);
        const origin = [
          item.page && msg('annotations.page', { page: escapeMarkdown(item.page) })(language),
          item.created_at?.slice(0, 10),
        ].filter(Boolean);
        if (origin.length > 0) blocks.push(`— ${origin.join(', ')}`);
      }
    }
    const name = only ? `citations-${slugify(only.title)}` : 'citations';
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.md"`);
    res.send(`${blocks.filter(Boolean).join('\n\n')}\n`);
  });

  return router;
}

/** Statistiques du compte, pour le web : `/api/statistics`. */
export function createStatisticsRouter({ statistics }: { statistics: StatisticsRepo }): Router {
  const router = Router();
  router.use(noStore);
  const schema = z.object({ year: z.coerce.number().int().min(1970).max(9999).optional() });
  router.get('/', (req, res) => {
    res.json(statistics.forYear(userId(req), parseWith(schema, req.query).year));
  });
  const goalSchema = z.strictObject({ year: z.number().int().min(1970).max(9999), books: z.number().int().min(1).max(10_000).nullable() });
  router.put('/goal', (req, res) => {
    const { year, books } = parseWith(goalSchema, req.body);
    statistics.setGoal(userId(req), year, books);
    res.status(204).end();
  });
  return router;
}

export const noStore: express.RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
