import { createHash } from 'node:crypto';
import type { Router } from 'express';
import type { ReviewsRepo } from '../repos/reviews.js';
import type { ShelvesRepo } from '../repos/shelves.js';
import { userId } from './books.js';
import { countUpload, createDeviceRouter, readDeviceId, type DeviceRouterDeps } from './device.js';

/** Étagères du compte, avec les livres que cette liseuse a, sous `/device/shelves`. Contrat : `docs/COMPANION.md`. */
export function createDeviceShelvesRouter({ shelves, ...deps }: DeviceRouterDeps & { shelves: ShelvesRepo }): Router {
  return createDeviceRouter(deps, 'device.httpsRequired', (router) => {
    router.get('/', countUpload(deps.uploadLimiter, 'device.tooMany'), (req, res) => {
      const owner = userId(req);
      const deviceId = readDeviceId(req, deps.access, req.query['device_id']);
      const enabled = deps.users.findById(owner)?.shelves_to_device === 1;
      const found = enabled ? shelves.onDevice(owner, deviceId) : [];
      const state = createHash('md5').update(JSON.stringify([enabled, found])).digest('hex');
      res.json({ format: 1, enabled, state, shelves: found });
    });
  });
}

/** « Lu » et notes donnés sur le site, que cette liseuse n'a pas encore, sous `/device/marks`. */
export function createDeviceMarksRouter({ reviews, ...deps }: DeviceRouterDeps & { reviews: ReviewsRepo }): Router {
  return createDeviceRouter(deps, 'device.httpsRequired', (router) => {
    router.get('/', countUpload(deps.uploadLimiter, 'device.tooMany'), (req, res) => {
      const owner = userId(req);
      const deviceId = readDeviceId(req, deps.access, req.query['device_id']);
      const enabled = deps.users.findById(owner)?.marks_to_device === 1;
      res.json({ format: 1, enabled, books: enabled ? reviews.marksFor(owner, deviceId) : [] });
    });
  });
}
