import { isIPv6 } from 'node:net';
import type { Request } from 'express';
import { HttpError } from '../lib/errors.js';

const SWEEP_THRESHOLD = 5_000;

/** Essais en cours de vérification pour une clé, et ceux qui attendent leur tour. */
interface Pending {
  count: number;
  waiting: (() => void)[];
}

/** Compteur d'échecs en mémoire : au plus `maxFailures` échecs par clé (réseau du client) sur la fenêtre glissante. */
export class AttemptLimiter {
  private readonly failures = new Map<string, number[]>();
  private readonly pending = new Map<string, Pending>();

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

  /**
   * Réserve un essai avant sa vérification ; `settle` le compte ou le rend. Les essais en cours et les échecs ne dépassent
   * jamais `maxFailures` : au-delà, celui-ci attend l'issue des autres, car une liseuse envoie beaucoup de requêtes valides
   * à la fois. Renvoie 0 une fois l'essai réservé, sinon les secondes à attendre.
   */
  private async reserve(key: string): Promise<number> {
    for (;;) {
      const retryAfter = this.retryAfterSeconds(key);
      if (retryAfter > 0) return retryAfter;
      const pending = this.pending.get(key) ?? { count: 0, waiting: [] };
      this.pending.set(key, pending);
      if (this.recent(key).length + pending.count < this.maxFailures) {
        pending.count += 1;
        return 0;
      }
      await new Promise<void>((resolve) => pending.waiting.push(resolve));
    }
  }

  private settle(key: string, failed: boolean): void {
    if (failed) this.recordFailure(key);
    const pending = this.pending.get(key);
    if (!pending) return;
    pending.count -= 1;
    const free = this.maxFailures - this.recent(key).length - pending.count;
    // Limite atteinte : tous repartent, avec un refus.
    const woken = pending.waiting.splice(0, this.retryAfterSeconds(key) > 0 ? pending.waiting.length : Math.max(0, free));
    if (pending.count === 0 && pending.waiting.length === 0) this.pending.delete(key);
    for (const wake of woken) wake();
  }

  /** Lance `verify`, au plus `maxFailures` fois sans succès. Renvoie son résultat, ou les secondes à attendre. */
  async attempt(key: string, verify: () => Promise<boolean>): Promise<boolean | number> {
    const retryAfter = await this.reserve(key);
    if (retryAfter > 0) return retryAfter;
    let failed = false;
    try {
      const valid = await verify();
      failed = !valid;
      return valid;
    } finally {
      this.settle(key, failed);
    }
  }
}

/** Réseau du client : son adresse, ou son préfixe /64 en IPv6, où un seul abonné dispose de milliards d'adresses. */
export function networkKey(req: Request): string {
  const address = (req.ip ?? 'inconnu').replace(/^::ffff:(?=\d+\.)/i, '').replace(/%.*$/, '');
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

function tooManyAttempts(retryAfter: number): HttpError {
  return new HttpError(429, 'auth.tooManyAttempts', { retryAfter });
}

/** Lève une erreur 429 si le réseau du client a dépassé le nombre d'échecs autorisé. */
export function assertNotBlocked(limiter: AttemptLimiter, req: Request): void {
  const retryAfter = limiter.retryAfterSeconds(networkKey(req));
  if (retryAfter > 0) throw tooManyAttempts(retryAfter);
}

/** Vérifie un mot de passe : l'essai compte dès avant le calcul, et n'est rendu que s'il réussit. Même erreur 429. */
export async function attemptPassword(limiter: AttemptLimiter, req: Request, verify: () => Promise<boolean>): Promise<boolean> {
  const result = await limiter.attempt(networkKey(req), verify);
  if (typeof result === 'number') throw tooManyAttempts(result);
  return result;
}
