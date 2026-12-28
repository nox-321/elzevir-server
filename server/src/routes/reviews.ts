import express, { Router } from 'express';
import { z } from 'zod';
import { parseWith } from '../lib/validate.js';
import type { ReviewsRepo } from '../repos/reviews.js';
import { MAX_REVIEW } from './books.js';
import { countUpload, createDeviceRouter, currentUserId, requireJson, type DeviceRouterDeps } from './device.js';
import { envelope, hash, text } from './reading-journal.js';

const MAX_BODY = '4mb';
const MAX_BOOKS = 5_000;

const reviewsSchema = z.strictObject({
  format: envelope.format.optional(),
  device_id: envelope.device_id.nullish(),
  books: z
    .array(
      z.strictObject({
        partial_md5: hash,
        rating: z.number().int().min(1).max(5).nullish().transform((value) => value ?? null),
        review: text(MAX_REVIEW),
      }),
    )
    .max(MAX_BOOKS),
});

/** Notes et avis saisis sur une liseuse, sous `/device/reviews`. */
export function createDeviceReviewsRouter({ reviews, ...deps }: DeviceRouterDeps & { reviews: ReviewsRepo }): Router {
  return createDeviceRouter(deps, 'reviews.httpsRequired', (router) => {
    router.put('/', countUpload(deps.uploadLimiter, 'reviews.tooMany'), requireJson, express.json({ limit: MAX_BODY }), (req, res) => {
      const { device_id: sent, books } = parseWith(reviewsSchema, req.body);
      const owner = currentUserId(req, deps.users);
      const deviceId = sent?.toLowerCase() ?? (req.deviceTokenId === undefined ? null : deps.access.deviceIdOf(req.deviceTokenId)) ?? '';
      const ignored = reviews.receive(owner, deviceId, books, Math.floor(Date.now() / 1000));
      res.json({ received: books.length - ignored.length, ignored });
    });
  });
}
