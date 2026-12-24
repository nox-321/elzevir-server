import type { Request } from 'express';
import { HttpError } from '../lib/errors.js';

const SWEEP_THRESHOLD = 5_000;

/** Compteur d'échecs en mémoire : au plus `maxFailures` échecs par clé (adresse IP) sur la fenêtre glissante. */
export class AttemptLimiter {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly maxFailures = 10,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  private recent(key: string): number[] {
    const threshold = this.now() - this.windowMs;
    const recent = (this.failures.get(key) ?? []).filter((timestamp) => timestamp > threshold);
    if (recent.length > 0) this.failures.set(key, recent);
    else this.failures.delete(key);
    return recent;
  }

  /** Secondes à attendre avant de pouvoir réessayer ; 0 si la clé n'est pas bloquée. */
  retryAfterSeconds(key: string): number {
    const recent = this.recent(key);
    if (recent.length < this.maxFailures) return 0;
    const oldest = recent[0] ?? this.now();
    return Math.max(1, Math.ceil((oldest + this.windowMs - this.now()) / 1000));
  }

  recordFailure(key: string): void {
    if (this.failures.size > SWEEP_THRESHOLD) for (const stored of [...this.failures.keys()]) this.recent(stored);
    const recent = this.recent(key);
    recent.push(this.now());
    this.failures.set(key, recent);
  }
}

export function clientKey(req: Request): string {
  return req.ip ?? 'inconnu';
}

/** Lève une erreur 429 si l'adresse du client a dépassé le nombre d'échecs autorisé. */
export function assertNotBlocked(limiter: AttemptLimiter, req: Request): void {
  const retryAfter = limiter.retryAfterSeconds(clientKey(req));
  if (retryAfter > 0) {
    throw new HttpError(429, 'auth.tooManyAttempts', { retryAfter });
  }
}
