import { isIPv6 } from 'node:net';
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

/** Réseau du client : son adresse, ou son préfixe /64 en IPv6, où un seul abonné dispose de milliards d'adresses. */
export function networkKey(req: Request): string {
  const address = clientKey(req).replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
  if (!isIPv6(address)) return address;
  const [head = '', tail] = address.toLowerCase().split('::');
  const groups = head === '' ? [] : head.split(':');
  if (tail !== undefined) {
    const last = tail === '' ? [] : tail.split(':');
    // Une adresse IPv4 en fin d'adresse vaut deux groupes ; elle ne touche pas le préfixe.
    const length = groups.length + last.length + (tail.includes('.') ? 1 : 0);
    groups.push(...Array.from({ length: Math.max(0, 8 - length) }, () => '0'), ...last);
  }
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Lève une erreur 429 si l'adresse du client a dépassé le nombre d'échecs autorisé. */
export function assertNotBlocked(limiter: AttemptLimiter, req: Request): void {
  const retryAfter = limiter.retryAfterSeconds(clientKey(req));
  if (retryAfter > 0) {
    throw new HttpError(429, 'auth.tooManyAttempts', { retryAfter });
  }
}
