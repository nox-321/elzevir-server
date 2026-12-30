import { Router, type Request, type Response } from 'express';
import { assertNotBlocked, networkKey, type AttemptLimiter } from '../auth/bruteforce.js';
import { passwordChangeRequired } from '../auth/session.js';
import type { Config } from '../config.js';
import { depositBook, type DepositDeps } from '../epub/deposit.js';
import { removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { requireHttps } from '../lib/https.js';
import { createRequestLog } from '../opds/request-log.js';
import { hashToken, type ProviderTokensRepo } from '../repos/provider-tokens.js';
import { createBookUpload, refuseUnreadableForm, userId } from './books.js';
import { countUpload, refuseOrigin, refuseUnreadable } from './device.js';

export interface ProviderRouterDeps extends DepositDeps {
  config: Pick<Config, 'opdsAllowHttp' | 'trustProxy'>;
  tokens: ProviderTokensRepo;
  /** Échecs d'authentification, par adresse ; à part, pour qu'un programme mal réglé ne bloque pas la connexion au site. */
  limiter: AttemptLimiter;
  /** Limite des envois, par utilisateur. */
  uploadLimiter: AttemptLimiter;
}

/**
 * Dépôt de livres par un programme externe, sous `/provider`. Le jeton ne vaut que pour cette route ; il n'est jamais
 * journalisé. Contrat : `docs/PROVIDER-API.md`.
 */
export function createProviderRouter({ config, tokens, limiter, uploadLimiter, epub, progress }: ProviderRouterDeps): Router {
  const router = Router();

  /** Expose le compte du jeton, relu à chaque appel : une révocation vaut aussitôt. */
  function identify(req: Request, res: Response, tokenHash: string): void {
    const holder = tokens.findHolder(tokenHash);
    if (!holder) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      throw new HttpError(401, 'provider.badToken');
    }
    req.user = holder.user;
    if (holder.mustChangePassword) {
      res.locals['failureReason'] = 'password_change_required';
      throw passwordChangeRequired();
    }
  }

  function readTokenHash(req: Request, res: Response): string {
    const header = req.get('authorization');
    if (header === undefined) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      throw new HttpError(401, 'provider.tokenRequired');
    }
    return hashToken(/^Bearer +(\S+) *$/i.exec(header)?.[1] ?? '');
  }

  router.use(createRequestLog(() => null));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(requireHttps(config, 'provider.httpsRequired'));
  router.use(refuseOrigin('provider.browserRefused'));
  router.use((req, res, next) => {
    assertNotBlocked(limiter, req);
    const tokenHash = readTokenHash(req, res);
    try {
      identify(req, res, tokenHash);
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) limiter.recordFailure(networkKey(req));
      throw error;
    }
    tokens.markUsed(tokenHash);
    next();
  });

  router.post('/v1/books', countUpload(uploadLimiter, 'provider.tooMany'), createBookUpload(epub.tmpDir), async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, 'upload.missing');
    try {
      // Le jeton a pu être révoqué, ou le compte supprimé, pendant la réception du corps.
      identify(req, res, readTokenHash(req, res));
    } catch (error) {
      await removeQuiet(file.path);
      throw error;
    }
    const deposit = await depositBook({ epub, progress }, { ownerId: userId(req), path: file.path, name: file.originalname });
    if (deposit.status === 'removed') throw new HttpError(409, 'book.removed', { status: 'removed' });
    res.status(deposit.status === 'added' ? 201 : 200).json(deposit);
  });

  router.use(() => {
    throw new HttpError(404, 'request.routeNotFound');
  });
  router.use(refuseUnreadableForm);
  router.use(refuseUnreadable);

  return router;
}
