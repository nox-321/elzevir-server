import express, { Router } from 'express';
import { z } from 'zod';
import { issueKey } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { AnnotationsRepo } from '../repos/annotations.js';
import type { InventoriesRepo } from '../repos/inventories.js';
import type { ProposalsRepo } from '../repos/proposals.js';
import type { StatisticsRepo } from '../repos/statistics.js';
import { userId } from './books.js';
import { countUpload, currentUserId, createDeviceRouter, deviceFields, readIdentity, requireJson, type DeviceRouterDeps } from './device.js';

const MAX_BODY = '1mb';
const MAX_BOOKS = 5_000;

const inventorySchema = z.strictObject({
  format: z.literal(1),
  ...deviceFields,
  books: z.array(z.string().regex(/^[0-9a-f]{32}$/i, { message: issueKey('inventory.hash') })).max(MAX_BOOKS),
});

export interface InventoryRouterDeps extends DeviceRouterDeps {
  inventories: InventoriesRepo;
  annotations: AnnotationsRepo;
  statistics: StatisticsRepo;
  proposals: ProposalsRepo;
}

/** Livres réellement présents sur une liseuse, sous `/device/inventory`. */
export function createInventoryRouter({ inventories, annotations, statistics, proposals, ...deps }: InventoryRouterDeps): Router {
  return createDeviceRouter(deps, 'inventory.httpsRequired', (router) => {
    router.put(
      '/',
      countUpload(deps.uploadLimiter, 'inventory.tooMany'),
      requireJson,
      express.json({ limit: MAX_BODY }),
      (req, res) => {
        const { device, books, ...fields } = parseWith(inventorySchema, req.body);
        const identity = readIdentity(fields);
        const owner = currentUserId(req, deps.users);
        const hashes = new Set(books.map((hash) => hash.toLowerCase()));
        const inventory = inventories.replace(owner, device, identity, hashes, Math.floor(Date.now() / 1000));
        const { matched, unknown, unknownBooks, removedBooks, bookIds } = inventory;
        res.json({
          received: hashes.size,
          matched,
          unknown,
          unknown_books: unknownBooks,
          removed_books: removedBooks,
          book_ids: bookIds,
          // Ce que le serveur a déjà de cette liseuse : elle n'envoie que le reste.
          ...(identity && {
            annotations: annotations.states(owner, identity.device_id.toLowerCase()),
            statistics: statistics.states(owner, identity.device_id.toLowerCase()),
            metadata: proposals.states(owner, identity.device_id.toLowerCase()),
          }),
        });
      },
    );
  });
}

/** Liseuses connues, pour l'écran Réglages : `/api/inventories`. */
export function createInventoriesRouter({ inventories }: Pick<InventoryRouterDeps, 'inventories'>): Router {
  const router = Router();

  router.get('/', (req, res) => {
    res.json(inventories.list(userId(req)));
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params['id']);
    if (!Number.isSafeInteger(id) || !inventories.forget(userId(req), id)) throw new HttpError(404, 'inventory.notFound');
    res.status(204).end();
  });

  return router;
}
