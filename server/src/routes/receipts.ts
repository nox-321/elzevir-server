import express, { type Router } from 'express';
import { z } from 'zod';
import { issueKey } from '../i18n/text.js';
import { parseWith } from '../lib/validate.js';
import type { BooksRepo } from '../repos/books.js';
import { countUpload, createDeviceRouter, currentUserId, requireJson, type DeviceRouterDeps } from './device.js';

const MAX_BODY = '1mb';
const MAX_BOOKS = 5_000;

const receiptSchema = z.strictObject({
  format: z.literal(1),
  books: z.array(z.string().regex(/^[0-9a-f]{32}$/i, { message: issueKey('inventory.hash') })).max(MAX_BOOKS),
});

export interface ReceiptsRouterDeps extends DeviceRouterDeps {
  books: BooksRepo;
}

/** Livres téléchargés arrivés entiers sur la liseuse, sous `/device/received`. */
export function createReceiptsRouter({ books, ...deps }: ReceiptsRouterDeps): Router {
  return createDeviceRouter(deps, 'receipt.httpsRequired', (router) => {
    router.post(
      '/',
      countUpload(deps.uploadLimiter, 'receipt.tooMany'),
      requireJson,
      express.json({ limit: MAX_BODY }),
      (req, res) => {
        const document = parseWith(receiptSchema, req.body);
        const hashes = new Set(document.books.map((hash) => hash.toLowerCase()));
        books.markDelivered(currentUserId(req, deps.users), hashes, req.deviceTokenId ?? null);
        // La réponse ne dit pas lesquelles correspondent à un livre.
        res.json({ received: hashes.size });
      },
    );
  });
}
