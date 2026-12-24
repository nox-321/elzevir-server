import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Config } from '../config.js';
import type { PlainKey } from '../i18n/messages.js';
import { HttpError } from './errors.js';

export function isSecureRequest(req: Request, trustProxy: number): boolean {
  if (req.secure) return true;
  if (trustProxy > 0) {
    const forwarded = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    return forwarded === 'https';
  }
  return false;
}

/** Refuse (403) les requêtes non chiffrées, sauf dérogation `OPDS_ALLOW_HTTP=true` (OPDS, kosync, sauvegardes et inventaires). */
export function requireHttps(config: Pick<Config, 'opdsAllowHttp' | 'trustProxy'>, text: PlainKey): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (config.opdsAllowHttp || isSecureRequest(req, config.trustProxy)) {
      next();
      return;
    }
    throw new HttpError(403, text);
  };
}
