import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import type { AuthUser } from '../auth/session.js';
import type { Db } from '../db.js';
import { md5String } from '../epub/hash.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { deviceName, type DeviceIdentity } from './devices.js';

export const PAIRING_SECONDS = 600;
/** Accès par compte. */
export const MAX_DEVICE_TOKENS = 20;
/** Demandes gardées à la fois, tous comptes confondus : n'importe qui peut en faire. */
export const MAX_PAIRINGS = 500;

/** Sans caractères qui se confondent sur un écran de liseuse : 0/O, 1/I/L, 2/Z, 5/S, 8/B. */
const CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679';
const CODE_LENGTH = 6;
const CODE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** `elz_` : le journal des requêtes masque ces valeurs si elles arrivent au mauvais endroit. */
const TOKEN_PREFIX = 'elz_dev_';
const POLL_PREFIX = 'elz_poll_';
const TOKEN = /^elz_dev_[A-Za-z0-9_-]{43}$/;

/** Écart minimal entre deux écritures de `last_used_at` : une synchronisation fait des dizaines de requêtes. */
const LAST_USED_STEP = 60;

/** Accès d'une liseuse, sans sa valeur, que le serveur ne connaît plus. Dates en secondes (epoch). */
export interface DeviceToken {
  id: number;
  device_id: string;
  name: string;
  model: string;
  created_at: number;
  last_used_at: number | null;
}

export interface PendingPairing {
  name: string;
  model: string;
  expires_in: number;
  /** Le compte a déjà un accès pour cette liseuse : il sera remplacé. */
  replaces: boolean;
}

export type PollResult = { status: 'pending' } | { status: 'gone' } | { status: 'paired'; username: string; token: string };

export interface DeviceAccessHolder {
  user: AuthUser;
  /** Accès de la liseuse (`device_tokens.id`). */
  tokenId: number;
  mustChangePassword: boolean;
  /** Faux dès que l'accès est révoqué. */
  isValid: () => boolean;
}

interface PairingRow extends DeviceIdentity {
  id: number;
  expires_at: number;
  user_id: number | null;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Code tel que l'utilisateur l'a saisi, ramené à sa forme exacte ; `null` s'il ne peut pas en être un. */
export function normalizeCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return CODE.test(code) ? code : null;
}

export function isDeviceToken(value: string): boolean {
  return TOKEN.test(value);
}

/** Association des liseuses par code, et accès qu'elles reçoivent. Contrat : `docs/COMPANION.md`. */
export class DeviceAccessRepo {
  /** `secret` : celui des sessions, gardé hors de la base. `now` : horloge en millisecondes. */
  constructor(
    private readonly db: Db,
    private readonly secret: Buffer,
    private readonly now: () => number = Date.now,
  ) {}

  private seconds(): number {
    return Math.floor(this.now() / 1000);
  }

  private codeHmac(code: string): string {
    return createHmac('sha256', this.secret).update(`device-pairing:${code}`).digest('hex');
  }

  private purge(): void {
    this.db.prepare('DELETE FROM device_pairings WHERE expires_at <= ?').run(this.seconds());
  }

  /** Nouvelle demande ; `null` si trop d'autres attendent. Le code et `pollToken` ne sont lisibles qu'ici. */
  start({ device_id, name, model }: DeviceIdentity): { code: string; pollToken: string } | null {
    const pollToken = POLL_PREFIX + randomBytes(32).toString('base64url');
    const run = this.db.transaction((): string | null => {
      this.purge();
      const { total } = this.db.prepare<[], { total: number }>('SELECT COUNT(*) AS total FROM device_pairings').get() ?? { total: 0 };
      if (total >= MAX_PAIRINGS) return null;
      const insert = this.db.prepare(
        `INSERT INTO device_pairings (code_hmac, poll_sha256, device_id, name, model, expires_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (code_hmac) DO NOTHING`,
      );
      for (;;) {
        const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
        const { changes } = insert.run(
          this.codeHmac(code), sha256(pollToken), device_id.toLowerCase(), name, model, this.seconds() + PAIRING_SECONDS,
        );
        if (changes > 0) return code;
      }
    });
    const code = run.immediate();
    return code === null ? null : { code, pollToken };
  }

  private findPending(code: string): PairingRow | undefined {
    this.purge();
    return this.db
      .prepare<[string], PairingRow>(
        'SELECT id, device_id, name, model, expires_at, user_id FROM device_pairings WHERE code_hmac = ? AND user_id IS NULL',
      )
      .get(this.codeHmac(code));
  }

  /** Liseuse qui affiche ce code ; `undefined` s'il est inconnu, expiré ou déjà confirmé, sans distinction. */
  lookup(userId: number, code: string): PendingPairing | undefined {
    const pairing = this.findPending(code);
    if (!pairing) return undefined;
    const known = this.db.prepare('SELECT 1 FROM device_tokens WHERE user_id = ? AND device_id = ?').get(userId, pairing.device_id);
    const { name, model, expires_at: expiresAt } = pairing;
    return { name, model, expires_in: expiresAt - this.seconds(), replaces: known !== undefined };
  }

  /** Attribue au compte la liseuse qui affiche ce code. L'accès n'est créé que lorsqu'elle vient le chercher. */
  confirm(userId: number, code: string): Pick<PendingPairing, 'name' | 'model'> | undefined {
    const run = this.db.transaction(() => {
      const pairing = this.findPending(code);
      if (!pairing) return undefined;
      const { total } = this.db
        .prepare<[number, number, string], { total: number }>(
          `SELECT COUNT(*) AS total FROM (SELECT device_id FROM device_tokens WHERE user_id = ?
             UNION SELECT device_id FROM device_pairings WHERE user_id = ?) WHERE device_id != ?`,
        )
        .get(userId, userId, pairing.device_id) ?? { total: 0 };
      if (total >= MAX_DEVICE_TOKENS) throw new HttpError(409, msg('pairing.tooManyDevices', { max: MAX_DEVICE_TOKENS }));
      this.db.prepare('UPDATE device_pairings SET user_id = ? WHERE id = ?').run(userId, pairing.id);
      return { name: pairing.name, model: pairing.model };
    });
    return run.immediate();
  }

  /** État d'une demande. Une fois confirmée, crée l'accès, remplace celui que la liseuse avait et oublie la demande. */
  poll(pollToken: string): PollResult {
    const run = this.db.transaction((): PollResult => {
      this.purge();
      const pairing = this.db
        .prepare<[string], PairingRow>('SELECT id, device_id, name, model, expires_at, user_id FROM device_pairings WHERE poll_sha256 = ?')
        .get(sha256(pollToken));
      if (!pairing) return { status: 'gone' };
      if (pairing.user_id === null) return { status: 'pending' };
      const user = this.db.prepare<[number], { username: string }>('SELECT username FROM users WHERE id = ?').get(pairing.user_id);
      if (!user) return { status: 'gone' };
      const name = deviceName(this.db, pairing.user_id, pairing.device_id, pairing.name);
      const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
      this.db.prepare('DELETE FROM device_pairings WHERE id = ?').run(pairing.id);
      this.db.prepare('DELETE FROM device_tokens WHERE user_id = ? AND device_id = ?').run(pairing.user_id, pairing.device_id);
      this.db
        .prepare(
          `INSERT INTO device_tokens (user_id, device_id, name, model, token_sha256, sync_key_sha256, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(pairing.user_id, pairing.device_id, name, pairing.model, sha256(token), sha256(md5String(token)), this.seconds());
      return { status: 'paired', username: user.username, token };
    });
    return run.immediate();
  }

  /** Avec le nom actuel de la liseuse, si elle a envoyé un inventaire ou une sauvegarde depuis. */
  list(userId: number): DeviceToken[] {
    return this.db
      .prepare<[number], DeviceToken>(
        `SELECT t.id, t.device_id, COALESCE(d.name, t.name) AS name, COALESCE(d.model, t.model) AS model, t.created_at, t.last_used_at
           FROM device_tokens t
           LEFT JOIN devices d ON d.id = (SELECT id FROM devices WHERE user_id = t.user_id AND lower(device_id) = t.device_id LIMIT 1)
          WHERE t.user_id = ? ORDER BY t.id`,
      )
      .all(userId);
  }

  /** Identifiant de la liseuse à qui est cet accès. */
  deviceIdOf(tokenId: number): string | null {
    return this.db.prepare<[number], { device_id: string }>('SELECT device_id FROM device_tokens WHERE id = ?').get(tokenId)?.device_id ?? null;
  }

  revoke(userId: number, id: number): boolean {
    return this.db.prepare('DELETE FROM device_tokens WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  /** Compte qu'ouvre ce jeton (catalogue et `/device/`), s'il est bien celui de `username`. */
  authenticate(username: string, token: string): DeviceAccessHolder | undefined {
    return this.findHolder('token_sha256', username, sha256(token));
  }

  /** Même contrôle pour kosync, où la liseuse envoie le MD5 du jeton. */
  authenticateSync(username: string, key: string): DeviceAccessHolder | undefined {
    return this.findHolder('sync_key_sha256', username, sha256(key.toLowerCase()));
  }

  private findHolder(column: 'token_sha256' | 'sync_key_sha256', username: string, hash: string): DeviceAccessHolder | undefined {
    const row = this.db
      .prepare<[string, string], AuthUser & { token_id: number; must_change_password: number }>(
        `SELECT u.id, u.username, u.role, u.language, u.must_change_password, t.id AS token_id
           FROM device_tokens t JOIN users u ON u.id = t.user_id WHERE t.${column} = ? AND u.username = ?`,
      )
      .get(hash, username);
    if (!row) return undefined;
    const { token_id: tokenId, must_change_password: mustChangePassword, ...user } = row;
    const now = this.seconds();
    this.db
      .prepare('UPDATE device_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)')
      .run(now, tokenId, now - LAST_USED_STEP);
    const isValid = (): boolean => this.db.prepare('SELECT 1 FROM device_tokens WHERE id = ?').get(tokenId) !== undefined;
    return { user, tokenId, mustChangePassword: mustChangePassword === 1, isValid };
  }
}
