import type { Request, RequestHandler } from 'express';

export interface ReceptionLimits {
  /** Durée accordée à la réception d'une requête, corps compris. */
  requestMs: number;
  /** Idem, pour l'envoi d'un livre par un compte authentifié. */
  uploadMs: number;
  /** Pendant l'envoi d'un livre : silence au-delà duquel il est abandonné (constaté au double, au plus tard). */
  idleMs: number;
}

const MINUTE = 60_000;

/** 5 minutes, valeur par défaut de Node ; 1 heure pour un livre : 300 Mo à 0,7 Mbit/s. */
export const RECEPTION_LIMITS: ReceptionLimits = { requestMs: 5 * MINUTE, uploadMs: 60 * MINUTE, idleMs: MINUTE };

const watches = new WeakMap<Request, { limits: ReceptionLimits; timer: NodeJS.Timeout }>();

/** Coupe une requête qui n'est pas reçue en entier, comme le fait Node ; sans effet sur une réponse lente. */
function cutIfIncomplete(req: Request): void {
  if (req.complete) return;
  if (req.res?.headersSent === false) req.socket.write('HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n');
  req.socket.destroy();
}

/**
 * Limite la durée de réception de chaque requête. À placer avant tout le reste : `server.requestTimeout`, commun à toutes
 * les routes, doit laisser passer les envois de livres et ne protège donc plus les autres.
 */
export function limitReception(limits: ReceptionLimits): RequestHandler {
  return (req, _res, next) => {
    const timer = setTimeout(() => cutIfIncomplete(req), limits.requestMs);
    watches.set(req, { limits, timer });
    // Émis une fois le corps reçu et lu, ou la connexion fermée ; pas dès la réponse, qui peut précéder la fin du corps.
    req.once('close', () => clearTimeout(watches.get(req)?.timer));
    next();
  };
}

/** Accorde à cet envoi le délai d'un livre. À appeler après l'authentification, juste avant de lire le corps. */
export function allowLongReception(req: Request): void {
  const watch = watches.get(req);
  if (!watch) return;
  const { uploadMs, idleMs } = watch.limits;
  const deadline = Date.now() + uploadMs;
  let received = req.socket.bytesRead;
  clearTimeout(watch.timer);
  watch.timer = setInterval(() => {
    const idle = req.socket.bytesRead === received;
    received = req.socket.bytesRead;
    if (req.complete) clearInterval(watch.timer);
    else if (idle || Date.now() >= deadline) cutIfIncomplete(req);
  }, Math.min(idleMs, uploadMs));
}
