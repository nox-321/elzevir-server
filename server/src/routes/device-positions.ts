import express, { type Router } from 'express';
import { z } from 'zod';
import { parseWith } from '../lib/validate.js';
import type { ProgressRepo } from '../repos/progress.js';
import { countUpload, createDeviceRouter, currentUserId, requireJson, type DeviceRouterDeps } from './device.js';
import { envelope, hash, text } from './reading-journal.js';

const positionsSchema = z.strictObject({
  ...envelope,
  books: z
    .array(
      z.strictObject({
        book: hash,
        progress: z.string().min(1).max(2_000),
        percentage: z.number().min(0).max(1),
        text: text(1_000),
      }),
    )
    .max(1_000),
});

const paramsSchema = z.object({ book: hash });

/** Texte du début de page, pour reprendre un EPUB d'un côté à l'autre, sous `/device/positions`. Contrat : `docs/COMPANION.md`. */
export function createDevicePositionsRouter({ progress, ...deps }: DeviceRouterDeps & { progress: ProgressRepo }): Router {
  return createDeviceRouter(deps, 'device.httpsRequired', (router) => {
    const count = countUpload(deps.uploadLimiter, 'device.tooMany');

    router.put('/', count, requireJson, express.json({ limit: '1mb' }), (req, res) => {
      const { device_id: deviceId, books } = parseWith(positionsSchema, req.body);
      const ignored = progress.recordTexts(currentUserId(req, deps.users), deviceId.toLowerCase(), books, Math.floor(Date.now() / 1000));
      res.json({ format: 1, received: books.length - ignored.length, ignored });
    });

    router.get('/:book', count, (req, res) => {
      const { book } = parseWith(paramsSchema, req.params);
      res.json({ format: 1, position: progress.webPosition(currentUserId(req, deps.users), book) });
    });
  });
}
