import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { HttpError } from './errors.js';
import { isSecureRequest } from './https.js';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

function parseUrl(value: string): URL | null {
  return URL.canParse(value) ? new URL(value) : null;
}

/** L'origine annoncée est-elle l'adresse à laquelle cette requête est arrivée ? */
function isOwnOrigin(origin: string, req: Request, trustProxy: number): boolean {
  const from = parseUrl(origin); // « null » n'est pas une adresse
  if (!from || (from.protocol !== 'https:' && from.protocol !== 'http:')) return false;
  if (from.protocol === 'http:' && isSecureRequest(req, trustProxy)) return false;
  const hosts = [req.get('host') ?? ''];
  // Un navigateur ne laisse pas un autre site poser cet en-tête sans l'accord du serveur.
  if (trustProxy > 0) hosts.push(...(req.get('x-forwarded-host') ?? '').split(','));
  return hosts.some((host) => {
    const own = parseUrl(`${from.protocol}//${host.trim()}`);
    if (!own || host.trim() === '') return false;
    if (own.host === from.host) return true;
    // Des proxys transmettent le nom sans le port (`$host` de nginx).
    return trustProxy > 0 && own.port === '' && !/:\d+$/.test(host.trim()) && own.hostname === from.hostname;
  });
}

/**
 * Refuse les écritures qu'une page d'un autre site ferait faire au navigateur, autre sous-domaine compris : `SameSite` ne
 * les arrête pas. `Sec-Fetch-Site`, que seul le navigateur pose, suffit quand il est là (HTTPS) ; sinon `Origin` est
 * comparé à l'adresse du serveur. Sans l'un ni l'autre, ce n'est pas un navigateur.
 */
export function refuseForeignWrites(trustProxy: number): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (READS.has(req.method)) return next();
    const site = req.get('sec-fetch-site')?.toLowerCase();
    const origin = req.get('origin');
    const allowed = site !== undefined ? site === 'same-origin' || site === 'none' : origin === undefined || isOwnOrigin(origin, req, trustProxy);
    if (!allowed) throw new HttpError(403, 'request.foreignOrigin');
    next();
  };
}
