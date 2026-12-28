import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Journal circulaire des requêtes des liseuses (OPDS, kosync, sauvegardes, inventaires, envois et accusés de réception de livres)
 * et des fournisseurs de livres.
 *
 * Deux sorties :
 *  1. une ligne compacte sur stdout, visible dans les logs du conteneur (Dokploy) ;
 *  2. un tampon mémoire (200 dernières requêtes) exposé par `GET /api/admin/opds-log`,
 *     pour diagnostiquer un client (KOReader) sans accès aux logs du serveur.
 *
 * Aucun mot de passe n'est journalisé : uniquement le nom d'utilisateur tenté
 * (Basic ou `x-auth-user`), jamais `x-auth-key`. Un jeton d'envoi placé par erreur dans
 * l'adresse ou un en-tête est masqué.
 */

export interface OpdsRequestEntry {
  ts: string;
  method: string;
  path: string;
  query: string;
  status: number;
  durationMs: number;
  username: string | null;
  userAgent: string | null;
  entries: number | null;
  reason: string | null;
}

const MAX_ENTRIES = 200;
const entries: OpdsRequestEntry[] = [];

/** Motif lisible associé à un code d'échec, pour ne pas relire le corps de la réponse. */
export function failureReason(status: number): string | null {
  switch (status) {
    case 400:
      return 'bad_request';
    case 401:
      return 'unauthorized';
    case 402:
      return 'registration_disabled';
    case 403:
      return 'https_required';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 410:
      return 'gone';
    case 413:
      return 'too_large';
    case 415:
      return 'unsupported_type';
    case 422:
      return 'invalid_book';
    case 429:
      return 'rate_limited';
    default:
      return status >= 500 ? 'server_error' : null;
  }
}

const TOKEN = /elz_[\w-]+/gi;

function maskToken<Value extends string | null>(value: Value): Value {
  return (value?.replace(TOKEN, 'elz_…') ?? value) as Value;
}

export function recordOpdsRequest(received: OpdsRequestEntry): void {
  const entry: OpdsRequestEntry = {
    ...received,
    path: maskToken(received.path),
    query: maskToken(received.query),
    username: maskToken(received.username),
    userAgent: maskToken(received.userAgent),
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) {
    entries.splice(0, entries.length - MAX_ENTRIES);
  }
  const query = entry.query ? `?${entry.query}` : '';
  const source = /^\/(opds|device|provider)(\/|$)/i.exec(entry.path)?.[1]?.toLowerCase() ?? 'kosync';
  process.stdout.write(
    `[${source}] ${entry.status} ${entry.method} ${entry.path}${query} ` +
      `user=${entry.username ?? '-'} entries=${entry.entries ?? '-'} ` +
      `reason=${entry.reason ?? '-'} ${entry.durationMs}ms ua="${entry.userAgent ?? '-'}"\n`,
  );
}

/**
 * Journalise chaque requête (statut, utilisateur, user-agent, nombre d'entrées).
 * À placer AVANT le contrôle HTTPS pour voir aussi les refus 403 et les 401.
 * Un gestionnaire peut préciser le motif d'échec dans `res.locals['failureReason']`.
 */
export function createRequestLog(attemptedUsername: (req: Request) => string | null): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      if (res.locals['skipRequestLog'] === true) return;
      const status = res.statusCode;
      const [rawPath, rawQuery] = req.originalUrl.split('?');
      const count: unknown = res.locals['opdsEntries'];
      const reason: unknown = res.locals['failureReason'];
      recordOpdsRequest({
        ts: new Date().toISOString(),
        method: req.method,
        path: rawPath ?? req.path,
        query: (rawQuery ?? '').slice(0, 120),
        status,
        durationMs: Number((process.hrtime.bigint() - startedAt) / 1_000_000n),
        username: req.user?.username ?? attemptedUsername(req),
        userAgent: (req.get('user-agent') ?? '').slice(0, 120) || null,
        entries: typeof count === 'number' ? count : null,
        reason: typeof reason === 'string' ? reason : failureReason(status),
      });
    });
    next();
  };
}

/** Laisse cette requête hors du journal. */
export function skipRequestLog(res: Response): void {
  res.locals['skipRequestLog'] = true;
}

/** Les plus récentes d'abord. */
export function listOpdsRequests(limit = 100): OpdsRequestEntry[] {
  const bounded = Number.isFinite(limit) ? Math.max(1, Math.min(MAX_ENTRIES, Math.trunc(limit))) : 100;
  return entries.slice(-bounded).reverse();
}

export function clearOpdsRequests(): void {
  entries.length = 0;
}
