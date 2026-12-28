import express, { Router } from 'express';
import { z } from 'zod';
import { editBook, type BookPatch } from '../epub/edit.js';
import { splitAuthorName } from '../epub/normalize.js';
import type { EpubContext } from '../epub/types.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { BooksRepo } from '../repos/books.js';
import type { ProposalsRepo } from '../repos/proposals.js';
import { userId } from './books.js';
import { countUpload, createDeviceRouter, currentUserId, requireJson, type DeviceRouterDeps } from './device.js';
import { envelope, hash, noStore, text } from './reading-journal.js';

const MAX_BODY = '4mb';
const MAX_BOOKS = 1_000;

// Mêmes limites que la correction d'une fiche sur le site.
const cardsSchema = z.strictObject({
  ...envelope,
  books: z
    .array(
      z.strictObject({
        book: hash,
        state: hash,
        fields: z.strictObject({
          title: text(500),
          authors: z.array(text(200)).max(30).nullish(),
          series: text(200),
          series_index: z.number().min(0).max(100_000).nullish(),
          language: text(35),
          description: text(20_000),
        }),
      }),
    )
    .max(MAX_BOOKS),
});

/** Modifications faites sur une liseuse, sous `/device/metadata`. */
export function createDeviceMetadataRouter({ proposals, ...deps }: DeviceRouterDeps & { proposals: ProposalsRepo }): Router {
  return createDeviceRouter(deps, 'metadata.httpsRequired', (router) => {
    router.put('/', countUpload(deps.uploadLimiter, 'metadata.tooMany'), requireJson, express.json({ limit: MAX_BODY }), (req, res) => {
      const { device_id: deviceId, books } = parseWith(cardsSchema, req.body);
      const owner = currentUserId(req, deps.users);
      const cards = books.map(({ fields, ...book }) => ({ ...book, fields: { ...fields, authors: fields.authors?.filter((name) => name !== null) } }));
      const ignored = proposals.receive(owner, deviceId.toLowerCase(), cards, Math.floor(Date.now() / 1000));
      res.json({ received: books.length - ignored.length, ignored });
    });
  });
}

const idsSchema = z.strictObject({ ids: z.array(z.number().int().positive()).min(1).max(6) });

/** Propositions en attente du compte, pour le web : `/api/metadata-proposals`. */
export function createProposalsRouter({ proposals, books, epub }: { proposals: ProposalsRepo; books: BooksRepo; epub: EpubContext }): Router {
  const router = Router();
  router.use(noStore);

  router.get('/', (req, res) => {
    res.json(proposals.list(userId(req)));
  });

  router.get('/count', (req, res) => {
    res.json({ count: proposals.count(userId(req)) });
  });

  /** Suit le chemin d'une correction faite sur le site, droits compris. */
  router.post('/accept', async (req, res) => {
    const owner = userId(req);
    const { ids } = parseWith(idsSchema, req.body);
    const { entryId, authors, series, values } = proposals.require(owner, ids);
    books.requireEditable(owner, entryId);
    if (values.has('series_index') && !values.has('series') && series === null) throw new HttpError(409, 'metadata.noSeries');
    const patch = Object.fromEntries(values) as BookPatch;
    if (values.has('authors')) {
      const known = new Map(authors.map((author) => [author.name, author.file_as]));
      patch.authors = (values.get('authors') as string[]).map((name) => ({ name, file_as: known.get(name) ?? splitAuthorName(name).file_as }));
    }
    await editBook(epub, owner, entryId, patch);
    proposals.settle(owner, ids);
    res.status(204).end();
  });

  router.post('/ignore', (req, res) => {
    proposals.ignore(userId(req), parseWith(idsSchema, req.body).ids);
    res.status(204).end();
  });

  return router;
}
