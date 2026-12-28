import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { AttemptLimiter, networkKey } from '../auth/bruteforce.js';
import type { Config } from '../config.js';
import type { PlainKey } from '../i18n/messages.js';
import { HttpError } from '../lib/errors.js';
import { requireHttps } from '../lib/https.js';
import { parseWith } from '../lib/validate.js';
import { createRequestLog, skipRequestLog } from '../opds/request-log.js';
import { PAIRING_SECONDS, normalizeCode, type DeviceAccessRepo } from '../repos/device-access.js';
import { userId } from './books.js';
import { deviceFields, refuseBrowser, refuseUnreadable, requireJson } from './device.js';

/** Secondes entre deux interrogations, annoncées à la liseuse. */
const POLL_INTERVAL = 5;
const MAX_BODY = '4kb';

const startSchema = z.strictObject({
  device_id: deviceFields.device_id.unwrap(),
  name: deviceFields.name.unwrap(),
  model: deviceFields.model.unwrap(),
});
const pollSchema = z.strictObject({ poll_token: z.string().min(1).max(200) });
const codeSchema = z.strictObject({ code: z.string().min(1).max(40) });

/** Limites par quart d'heure. À part de la connexion au site, qu'elles ne doivent pas bloquer. */
export interface PairingLimiters {
  /** Demandes de code, par réseau. */
  starts: AttemptLimiter;
  /** Interrogations, par réseau. */
  polls: AttemptLimiter;
  /** Codes faux, par réseau et par compte. */
  codes: AttemptLimiter;
}

/** 900 interrogations : cinq liseuses à la fois derrière la même adresse. */
export function createPairingLimiters(): PairingLimiters {
  return { starts: new AttemptLimiter(10), polls: new AttemptLimiter(900), codes: new AttemptLimiter(10) };
}

function assertAllowed(limiter: AttemptLimiter, key: string, text: PlainKey): void {
  const retryAfter = limiter.retryAfterSeconds(key);
  if (retryAfter > 0) throw new HttpError(429, text, { retryAfter });
}

export interface PairingRouterDeps {
  config: Pick<Config, 'opdsAllowHttp' | 'trustProxy'>;
  access: DeviceAccessRepo;
  limiters: PairingLimiters;
}

/** Côté liseuse, sans authentification : demander un code, puis attendre l'accès. Sous `/device/pair`. */
export function createPairingRouter({ config, access, limiters }: PairingRouterDeps): Router {
  const router = Router();
  const json = express.json({ limit: MAX_BODY });
  const count = (limiter: AttemptLimiter) => (req: Request, _res: unknown, next: () => void) => {
    assertAllowed(limiter, networkKey(req), 'pairing.tooManyRequests');
    limiter.recordFailure(networkKey(req));
    next();
  };

  router.use(createRequestLog(() => null));
  router.use(requireHttps(config, 'pairing.httpsRequired'));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(refuseBrowser);

  router.post('/', count(limiters.starts), requireJson, json, (req, res) => {
    const started = access.start(parseWith(startSchema, req.body));
    if (!started) throw new HttpError(503, 'pairing.busy', { retryAfter: 60 });
    res.status(201).json({ code: started.code, poll_token: started.pollToken, expires_in: PAIRING_SECONDS, interval: POLL_INTERVAL });
  });

  router.post('/poll', count(limiters.polls), requireJson, json, (req, res) => {
    const result = access.poll(parseWith(pollSchema, req.body).poll_token);
    if (result.status === 'gone') throw new HttpError(410, 'pairing.gone');
    if (result.status === 'pending') {
      // Cent vingt par association : elles chasseraient tout le reste du journal.
      skipRequestLog(res);
      res.status(202).json({ status: 'pending' });
      return;
    }
    res.json({ username: result.username, token: result.token });
  });

  router.use(() => {
    throw new HttpError(404, 'request.routeNotFound');
  });
  router.use(refuseUnreadable);

  return router;
}

/** Côté site : reconnaître la liseuse qui affiche un code, puis la confirmer. Sous `/api/device-pairings`. */
export function createPairingConfirmRouter({ access, limiters }: Omit<PairingRouterDeps, 'config'>): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  /** Cherche avec le code reçu ; chaque code faux compte, pour qu'on ne puisse pas tomber sur la liseuse d'un autre. */
  function withCode<Found>(req: Request, find: (owner: number, code: string) => Found | undefined): Found {
    const owner = userId(req);
    const keys = [`compte ${owner}`, `réseau ${networkKey(req)}`];
    for (const key of keys) assertAllowed(limiters.codes, key, 'pairing.tooManyCodes');
    const code = normalizeCode(parseWith(codeSchema, req.body).code);
    const found = code === null ? undefined : find(owner, code);
    if (found === undefined) {
      // Une saisie incomplète ne peut être le code de personne : elle ne compte pas.
      if (code !== null) for (const key of keys) limiters.codes.recordFailure(key);
      throw new HttpError(404, 'pairing.badCode');
    }
    return found;
  }

  router.post('/lookup', (req, res) => {
    res.json(withCode(req, (owner, code) => access.lookup(owner, code)));
  });

  router.post('/confirm', (req, res) => {
    const device = withCode(req, (owner, code) => access.confirm(owner, code));
    process.stdout.write(`[comptes] Liseuse associée au compte « ${req.user?.username} ».\n`);
    res.json(device);
  });

  return router;
}

/** Accès des liseuses du compte connecté, sans leur valeur. Sous `/api/device-tokens`. */
export function createDeviceTokensRouter({ access }: Pick<PairingRouterDeps, 'access'>): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (req, res) => {
    res.json(access.list(userId(req)));
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params['id']);
    if (!Number.isSafeInteger(id) || !access.revoke(userId(req), id)) throw new HttpError(404, 'pairing.accessNotFound');
    res.status(204).end();
  });

  return router;
}
