import { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { DevicesRepo } from '../repos/devices.js';
import { userId } from './books.js';
import { deviceFields } from './device.js';

const renameSchema = z.strictObject({ name: deviceFields.name.unwrap() });

/** Liseuses identifiées du compte, par leur identifiant : les renommer, les oublier. Sous `/api/devices`. */
export function createDevicesRouter({ devices }: { devices: DevicesRepo }): Router {
  const router = Router();

  const deviceId = (req: Request): string => String(req.params['id']).toLowerCase();

  router.patch('/:id', (req, res) => {
    if (!devices.rename(userId(req), deviceId(req), parseWith(renameSchema, req.body).name)) throw new HttpError(404, 'inventory.notFound');
    res.status(204).end();
  });

  router.delete('/:id', (req, res) => {
    if (!devices.forget(userId(req), deviceId(req))) throw new HttpError(404, 'inventory.notFound');
    res.status(204).end();
  });

  return router;
}
