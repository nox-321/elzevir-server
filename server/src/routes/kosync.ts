import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AttemptLimiter } from '../auth/bruteforce.js';
import { createKosyncAuth, kosyncUsername } from '../auth/kosync.js';
import type { Config } from '../config.js';
import { errorLanguage } from '../i18n/request.js';
import { issueKey, msg, type LocalizedText } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { requireHttps } from '../lib/https.js';
import { parseWith } from '../lib/validate.js';
import { createRequestLog } from '../opds/request-log.js';
import type { DeviceAccessRepo } from '../repos/device-access.js';
import type { ProgressRepo } from '../repos/progress.js';
import type { UsersRepo } from '../repos/users.js';

/** Codes d'erreur du serveur de référence KOReader. */
export const KOSYNC_CODES = {
  internal: 2000,
  unauthorized: 2001,
  invalidRequest: 2003,
  documentMissing: 2004,
  registrationDisabled: 2005,
} as const;

const MAX_BODY = '16kb';

export interface KosyncRouterDeps {
  config: Pick<Config, 'opdsAllowHttp' | 'trustProxy' | 'defaultLanguage'>;
  users: UsersRepo;
  access: DeviceAccessRepo;
  progress: ProgressRepo;
  /** Compteur dédié : une liseuse mal configurée ne doit pas bloquer la connexion web ou OPDS de la même adresse. */
  limiter: AttemptLimiter;
  /** Horloge en millisecondes. */
  now?: () => number;
}

/** Identifiant opaque : un MD5 pour KOReader, mais d'autres clients kosync envoient leur propre format. */
const documentSchema = z
  .string()
  .regex(/^[A-Za-z0-9_]{1,128}$/, { message: issueKey('validation.document') });

/** Les MD5 sont rangés en minuscules, comme les hashs des livres ; tout autre identifiant est conservé tel quel. */
function normalizeDocument(document: string): string {
  return /^[0-9a-f]{32}$/i.test(document) ? document.toLowerCase() : document;
}

const progressSchema = z.object({
  document: documentSchema,
  progress: z.string().min(1).max(2_000),
  percentage: z.number().min(0).max(1),
  device: z.string().min(1).max(200),
  device_id: z.string().max(200).default(''),
});

interface KosyncFailure {
  status: number;
  code: number;
  text: LocalizedText;
  retryAfter?: number;
}

/** Traduit une erreur au format kosync : KOReader affiche `message` (sans l'interpréter), pas le champ `error` de l'API web. */
function toKosyncFailure(error: unknown): KosyncFailure {
  if (error instanceof HttpError) {
    const { code, retryAfter } = error.details;
    const fallback = error.status === 401 || error.status === 429 ? KOSYNC_CODES.unauthorized : KOSYNC_CODES.invalidRequest;
    return {
      status: error.status,
      code: typeof code === 'number' ? code : fallback,
      text: error.text,
      ...(typeof retryAfter === 'number' ? { retryAfter } : {}),
    };
  }
  // Corps illisible (JSON mal formé, trop volumineux, encodage inconnu) ou paramètre d'URL mal encodé.
  const { status, type } = error as { status?: number; type?: string };
  if (status !== undefined && status >= 400 && status < 500) {
    const text = type === 'entity.too.large' ? msg('kosync.bodyTooLarge') : msg('request.unreadable');
    return { status: 403, code: KOSYNC_CODES.invalidRequest, text };
  }
  console.error(error);
  return { status: 500, code: KOSYNC_CODES.internal, text: msg('request.internalError') };
}

/** Valide `data` ; toute anomalie devient un `403` (le protocole n'utilise pas `400`). */
function parseKosync<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  try {
    return parseWith(schema, data);
  } catch (error) {
    if (error instanceof HttpError) throw new HttpError(403, error.text, { code: KOSYNC_CODES.invalidRequest });
    throw error;
  }
}

function assertDocumentPresent(body: unknown): void {
  const document = typeof body === 'object' && body !== null ? (body as { document?: unknown }).document : undefined;
  if (document === undefined || document === null || document === '') {
    throw new HttpError(403, 'kosync.documentMissing', { code: KOSYNC_CODES.documentMissing });
  }
}

function userId(req: Request): number {
  if (!req.user) throw new HttpError(401, 'auth.required');
  return req.user.id;
}

/**
 * Protocole kosync (plugin « Progress sync » de KOReader), servi à la racine : `/users/*`, `/syncs/*`, `/healthcheck`
 * et `/robots.txt`. À monter avant le front, qui répond à tout autre `GET`.
 */
export function createKosyncRouter({ config, users, access, progress, limiter, now = Date.now }: KosyncRouterDeps): Router {
  const router = Router();
  const log = createRequestLog(kosyncUsername);
  const auth = createKosyncAuth(users, access, limiter);
  // KOReader n'annonce pas toujours le même type de contenu : le corps est lu comme du JSON dans tous les cas.
  const json = express.json({ limit: MAX_BODY, type: () => true });

  router.get('/healthcheck', log, (_req, res) => {
    res.json({ state: 'OK' });
  });

  router.get('/robots.txt', log, (_req, res) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /\n');
  });

  router.use(
    ['/users', '/syncs'],
    log,
    requireHttps(config, 'kosync.httpsRequired'),
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    },
  );

  router.post('/users/create', () => {
    throw new HttpError(402, 'kosync.registrationDisabled', {
      code: KOSYNC_CODES.registrationDisabled,
    });
  });

  router.get('/users/auth', auth, (_req, res) => {
    res.json({ authorized: 'OK' });
  });

  router.put('/syncs/progress', auth, json, (req, res) => {
    assertDocumentPresent(req.body);
    const entry = parseKosync(progressSchema, req.body);
    const timestamp = Math.floor(now() / 1000);
    progress.record(userId(req), { ...entry, document: normalizeDocument(entry.document), updated_at: timestamp }, req.deviceTokenId ?? null);
    res.json({ document: entry.document, timestamp });
  });

  router.get('/syncs/progress/:document', auth, (req, res) => {
    const document = parseKosync(documentSchema, req.params['document']);
    const found = progress.resolve(userId(req), normalizeDocument(document));
    if (!found) {
      res.json({});
      return;
    }
    const { updated_at: timestamp, ...rest } = found;
    res.json({ ...rest, document, timestamp });
  });

  // Sans ce repli, le front répondrait 200 (HTML) à un GET inconnu et KOReader croirait à un succès.
  router.use(['/users', '/syncs'], () => {
    throw new HttpError(404, 'request.routeNotFound');
  });

  router.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const { status, code, text, retryAfter } = toKosyncFailure(error);
    if (retryAfter !== undefined) res.setHeader('Retry-After', String(retryAfter));
    // Un 403 est journalisé « https_required » par défaut ; passé l'authentification, il s'agit d'un corps refusé.
    if (status === 403 && (req.user || !(error instanceof HttpError))) res.locals['failureReason'] = 'invalid_request';
    res.status(status).json({ code, message: text(errorLanguage(req, config.defaultLanguage)) });
  });

  return router;
}
