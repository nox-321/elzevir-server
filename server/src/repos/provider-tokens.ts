import { createHash, randomBytes } from 'node:crypto';
import type { AuthUser } from '../auth/session.js';
import type { Db } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { msg } from '../i18n/text.js';

export const MAX_TOKENS = 10;

/** Un jeton sans sa valeur, que le serveur ne connaît plus. Dates en secondes (epoch). */
export interface ProviderToken {
  id: number;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

export interface TokenHolder {
  user: AuthUser;
  mustChangePassword: boolean;
}

const COLUMNS = 'id, name, created_at, last_used_at';

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Jetons d'envoi : ils ne donnent accès qu'à `POST /provider/v1/books`. */
export class ProviderTokensRepo {
  constructor(private readonly db: Db) {}

  list(userId: number): ProviderToken[] {
    return this.db.prepare<[number], ProviderToken>(`SELECT ${COLUMNS} FROM provider_tokens WHERE user_id = ? ORDER BY id`).all(userId);
  }

  /** `token` n'est lisible qu'ici. */
  create(userId: number, name: string): ProviderToken & { token: string } {
    const token = `elz_${randomBytes(32).toString('base64url')}`;
    const run = this.db.transaction((): ProviderToken => {
      if (this.list(userId).length >= MAX_TOKENS) throw new HttpError(409, msg('tokens.tooMany', { max: MAX_TOKENS }));
      const [created] = this.db
        .prepare<[number, string, string], ProviderToken>(
          `INSERT INTO provider_tokens (user_id, name, token_sha256) VALUES (?, ?, ?) RETURNING ${COLUMNS}`,
        )
        .all(userId, name, hashToken(token));
      if (!created) throw new Error('Création du jeton impossible.');
      return created;
    });
    return { ...run.immediate(), token };
  }

  revoke(userId: number, id: number): boolean {
    return this.db.prepare('DELETE FROM provider_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  /** Compte auquel appartient un jeton, s'il n'est pas révoqué. */
  findHolder(tokenHash: string): TokenHolder | undefined {
    const row = this.db
      .prepare<[string], AuthUser & { must_change_password: number }>(
        `SELECT u.id, u.username, u.role, u.language, u.must_change_password
           FROM provider_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_sha256 = ?`,
      )
      .get(tokenHash);
    if (!row) return undefined;
    const { must_change_password: mustChangePassword, ...user } = row;
    return { user, mustChangePassword: mustChangePassword === 1 };
  }

  markUsed(tokenHash: string): void {
    this.db.prepare("UPDATE provider_tokens SET last_used_at = CAST(strftime('%s', 'now') AS INTEGER) WHERE token_sha256 = ?").run(tokenHash);
  }
}
