import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { HttpError } from '../lib/errors.js';
import type { DeviceAccessRepo } from '../repos/device-access.js';
import type { UsersRepo } from '../repos/users.js';
import { AttemptLimiter, assertNotBlocked, networkKey } from './bruteforce.js';
import type { AuthUser } from './session.js';

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Comparaison à temps constant (les deux valeurs sont d'abord ramenées à une empreinte de longueur fixe). */
export function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/**
 * Valeur initiale de `users.sync_key_md5` : aléatoire, donc inutilisable tant que l'utilisateur n'a pas généré sa clé
 * depuis l'écran Réglages. Ne jamais la dériver du mot de passe web (MD5 non salé).
 */
export function randomSyncKeyMd5(): string {
  return randomBytes(16).toString('hex');
}

/** Identifiant annoncé par la liseuse. Node lit les en-têtes en latin1 alors que KOReader envoie de l'UTF-8. */
export function kosyncUsername(req: Request): string | null {
  const raw = req.get('x-auth-user');
  return raw ? Buffer.from(raw, 'latin1').toString('utf8') : null;
}

/** Middleware kosync : `x-auth-user` + `x-auth-key` (MD5 de la clé saisie dans KOReader) comparé à `users.sync_key_md5`, ou MD5 de l'accès d'une liseuse associée. */
export function createKosyncAuth(users: UsersRepo, access: DeviceAccessRepo, limiter: AttemptLimiter): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    assertNotBlocked(limiter, req);
    const username = kosyncUsername(req);
    const key = req.get('x-auth-key');
    const user = username ? users.findByUsername(username) : undefined;
    const holder = username && key ? access.authenticateSync(username, key) : undefined;
    if (holder) {
      req.user = holder.user;
      req.deviceTokenId = holder.tokenId;
      next();
      return;
    }
    const valid = user !== undefined && key !== undefined && constantTimeEquals(key.toLowerCase(), user.sync_key_md5.toLowerCase());
    if (!user || !valid) {
      limiter.recordFailure(networkKey(req));
      throw new HttpError(401, 'auth.badSyncCredentials');
    }
    const authenticated: AuthUser = { id: user.id, username: user.username, role: user.role, language: user.language };
    req.user = authenticated;
    next();
  };
}
