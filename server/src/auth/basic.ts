import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { HttpError } from '../lib/errors.js';
import { isDeviceToken, type DeviceAccessRepo } from '../repos/device-access.js';
import type { UserRecord, UsersRepo } from '../repos/users.js';
import { AttemptLimiter, assertNotBlocked, attemptPassword } from './bruteforce.js';
import { isCurrentPassword } from './confirm.js';
import { verifyAgainstDummy } from './password.js';
import { passwordChangeRequired, type AuthUser } from './session.js';

export const BASIC_REALM = 'Elzevir';

function challenge(res: Response): void {
  res.setHeader('WWW-Authenticate', `Basic realm="${BASIC_REALM}", charset="UTF-8"`);
}

function decodeCredentials(header: string | undefined): { username: string; password: string } | null {
  const match = /^Basic\s+([A-Za-z0-9+/=_-]+)\s*$/i.exec(header ?? '');
  if (!match?.[1]) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  if (separator === -1) return null;
  return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) };
}

/** Nom d'utilisateur annoncé par un en-tête Basic, pour le journal des requêtes. */
export function basicUsername(header: string | undefined): string | null {
  return decodeCredentials(header)?.username ?? null;
}

/**
 * Middleware HTTP Basic (catalogue OPDS et routes `/device/`) : vérifie l'identifiant et le mot de passe (argon2id),
 * `realm="Elzevir"`. L'accès d'une liseuse associée vaut mot de passe. Le mot de passe arrive en clair : HTTPS obligatoire en production. Un mot de passe temporaire est refusé.
 */
export function createBasicAuth(users: UsersRepo, access: DeviceAccessRepo, limiter: AttemptLimiter): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    assertNotBlocked(limiter, req);
    const credentials = decodeCredentials(req.get('authorization'));
    if (!credentials) {
      challenge(res);
      throw new HttpError(401, 'auth.required');
    }
    if (isDeviceToken(credentials.password)) {
      const holder = access.authenticate(credentials.username, credentials.password);
      if (!holder) {
        // Pas compté : un jeton ne se devine pas, et une liseuse révoquée bloquerait la connexion au site de tout son réseau.
        challenge(res);
        throw new HttpError(401, 'auth.badCredentials');
      }
      req.user = holder.user;
      if (holder.mustChangePassword) {
        res.locals['failureReason'] = 'password_change_required';
        throw passwordChangeRequired();
      }
      req.isAccessValid = holder.isValid;
      req.deviceTokenId = holder.tokenId;
      next();
      return;
    }
    let user: UserRecord | undefined;
    const valid = await attemptPassword(limiter, req, async () => {
      user = users.findByUsername(credentials.username);
      if (user) return isCurrentPassword(users, user, credentials.password);
      await verifyAgainstDummy(credentials.password);
      return false;
    });
    if (!user || !valid) {
      challenge(res);
      throw new HttpError(401, 'auth.badCredentials');
    }
    if (user.must_change_password === 1) {
      res.locals['failureReason'] = 'password_change_required';
      throw passwordChangeRequired();
    }
    const authenticated: AuthUser = { id: user.id, username: user.username, role: user.role, language: user.language };
    req.user = authenticated;
    next();
  };
}
