import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { ProviderTokensRepo } from '../repos/provider-tokens.js';
import { userId } from './books.js';

const createSchema = z.strictObject({ name: z.string().trim().min(1).max(60) });

/** Jetons d'envoi du compte connecté. La valeur d'un jeton n'est renvoyée qu'à sa création. */
export function createProviderTokensRouter({ tokens }: { tokens: ProviderTokensRepo }): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (req, res) => {
    res.json(tokens.list(userId(req)));
  });

  router.post('/', (req, res) => {
    const { name } = parseWith(createSchema, req.body);
    res.status(201).json(tokens.create(userId(req), name));
  });

  router.delete('/:id', (req, res) => {
    if (!tokens.revoke(userId(req), Number(req.params.id))) throw new HttpError(404, 'tokens.notFound');
    res.status(204).end();
  });

  return router;
}
