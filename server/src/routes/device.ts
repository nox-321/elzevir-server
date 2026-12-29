import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { basicUsername, createBasicAuth } from '../auth/basic.js';
import type { AttemptLimiter } from '../auth/bruteforce.js';
import type { Config } from '../config.js';
import { issueKey } from '../i18n/text.js';
import type { PlainKey } from '../i18n/messages.js';
import { HttpError } from '../lib/errors.js';
import { requireHttps } from '../lib/https.js';
import { parseWith } from '../lib/validate.js';
import { createRequestLog } from '../opds/request-log.js';
import { SERVER_VERSION } from '../lib/version.js';
import type { DeviceAccessRepo } from '../repos/device-access.js';
import type { DeviceIdentity } from '../repos/devices.js';
import type { UsersRepo } from '../repos/users.js';
import { userId } from './books.js';

export interface DeviceRouterDeps {
  config: Pick<Config, 'opdsAllowHttp' | 'trustProxy'>;
  users: UsersRepo;
  access: DeviceAccessRepo;
  /** Anti-bruteforce partagé avec le web et OPDS. */
  limiter: AttemptLimiter;
  /** Limite des envois, par utilisateur. */
  uploadLimiter: AttemptLimiter;
}

/**
 * Socle des routes du plugin KOReader, sous `/device/` : journal, HTTPS et authentification Basic, comme le catalogue
 * OPDS. `addRoutes` pose les routes ; toute autre adresse répond 404.
 */
export function createDeviceRouter(
  { config, users, access, limiter }: Omit<DeviceRouterDeps, 'uploadLimiter'>,
  httpsRequired: PlainKey,
  addRoutes: (router: Router) => void,
): Router {
  const router = Router();

  router.use(createRequestLog((req) => basicUsername(req.get('authorization'))));
  router.use(requireHttps(config, httpsRequired));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(createBasicAuth(users, access, limiter));

  addRoutes(router);

  // Sans ce repli, le front répondrait 200 (HTML) à un GET inconnu.
  router.use(() => {
    throw new HttpError(404, 'request.routeNotFound');
  });

  router.use(refuseUnreadable);

  return router;
}

/** Groupes de routes que ce serveur propose au module, depuis la 1.6.1. Contrat : `docs/COMPANION.md`. */
const DEVICE_FEATURES = ['library', 'positions', 'highlights', 'shelves', 'marks'];

/** Date SQL (UTC) en secondes. */
export const epochSeconds = (date: string): number => Math.floor(Date.parse(`${date.replace(' ', 'T')}Z`) / 1000);

/** Version du serveur, sous `/device/info` : pour la liseuse, et pour vérifier ses identifiants. */
export function createDeviceInfoRouter(deps: Omit<DeviceRouterDeps, 'uploadLimiter'>): Router {
  return createDeviceRouter(deps, 'device.httpsRequired', (router) => {
    router.get('/', (_req, res) => {
      res.json({ version: SERVER_VERSION, features: DEVICE_FEATURES });
    });
  });
}

/** Encodage inconnu, envoi interrompu, URL mal encodée : le gestionnaire commun en ferait une erreur 500. */
export const refuseUnreadable: ErrorRequestHandler = (error: unknown, _req, _res, next) => {
  const { status, type } = error as { status?: number; type?: string };
  const known = error instanceof HttpError || type === 'entity.parse.failed' || type === 'entity.too.large';
  next(!known && status !== undefined && status >= 400 && status < 500 ? new HttpError(status, 'request.unreadable') : error);
};

/** Compte chaque envoi, même refusé ensuite, avant d'en lire le corps. */
export function countUpload(uploadLimiter: AttemptLimiter, tooMany: PlainKey): RequestHandler {
  return (req, _res, next) => {
    const key = String(userId(req));
    const retryAfter = uploadLimiter.retryAfterSeconds(key);
    if (retryAfter > 0) throw new HttpError(429, tooMany, { retryAfter });
    uploadLimiter.recordFailure(key);
    next();
  };
}

/** Compte de la requête, relu : il a pu être supprimé, et son identifiant réattribué, ou l'accès de la liseuse révoqué, pendant la réception du corps. */
export function currentUserId(req: Request, users: UsersRepo): number {
  const id = userId(req);
  if (users.findById(id)?.username !== req.user?.username || req.isAccessValid?.() === false) throw new HttpError(401, 'auth.required');
  return id;
}

/** Identifiant de la liseuse qui demande, en minuscules : celui qu'elle donne, ou celui de son association. */
export function readDeviceId(req: Request, access: DeviceAccessRepo, sent: unknown): string {
  if (sent !== undefined && sent !== '') return parseWith(z.object({ device_id: deviceFields.device_id.unwrap() }), { device_id: sent }).device_id.toLowerCase();
  const paired = req.deviceTokenId === undefined ? null : access.deviceIdOf(req.deviceTokenId);
  if (paired === null) throw new HttpError(400, 'device.idRequired');
  return paired;
}

const MAX_DEVICE_NAME = 40;

/** Champs communs aux documents JSON d'une liseuse. Un ancien module n'envoie que `device`. */
export const deviceFields = {
  device: z.string().min(1).max(80),
  device_id: z.string().regex(/^[0-9a-f]{32}$/i, { message: issueKey('device.id') }).optional(),
  // Compté en caractères : `max` compterait un emoji pour deux.
  name: z
    .string()
    .trim()
    .refine((name) => name !== '' && [...name].length <= MAX_DEVICE_NAME, { message: issueKey('device.name') })
    .optional(),
  model: z.string().min(1).max(80).optional(),
};

/** Identité de la liseuse, ou `null` pour un ancien module ; ses trois champs vont ensemble. */
export function readIdentity({ device_id, name, model }: { [Field in keyof DeviceIdentity]?: string | undefined }): DeviceIdentity | null {
  if (device_id !== undefined && name !== undefined && model !== undefined) return { device_id, name, model };
  if (device_id === undefined && name === undefined && model === undefined) return null;
  throw new HttpError(400, 'device.incompleteIdentity');
}

/** Un formulaire d'un autre site ne peut pas annoncer du JSON : il ne peut donc rien déposer. */
export const requireJson: RequestHandler = (req, _res, next) => {
  if (req.is('application/json') === false) throw new HttpError(415, 'device.jsonRequired');
  next();
};

/**
 * Pour une route qui reçoit un formulaire : un navigateur qui a gardé le mot de passe du catalogue le joindrait à celui
 * d'un autre site, mais il annonce toujours l'origine d'un envoi. KOReader n'en a pas.
 */
export function refuseOrigin(text: PlainKey): RequestHandler {
  return (req, res, next) => {
    if (req.get('origin') !== undefined) {
      res.locals['failureReason'] = 'browser';
      throw new HttpError(403, text);
    }
    next();
  };
}

export const refuseBrowser = refuseOrigin('device.browserRefused');
