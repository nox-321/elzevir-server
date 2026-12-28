import type { Db } from '../db.js';
import { HttpError } from '../lib/errors.js';
import { VISIBLE_ENTRY } from './library.js';

/** Liseuse qui demande : son accès (`device_tokens.id`), ou `null` si elle n'est pas reconnue (mot de passe). */
export type DeviceView = number | null;

/** Une liseuse non reconnue voit encore un envoi à « Toutes » ce temps-là après que les autres l'ont reçu. */
export const OPEN_DAYS = 30;
const OPEN_MS = OPEN_DAYS * 86_400_000;
const STILL_OPEN = `open_since > unixepoch() * 1000 - ${OPEN_MS}`;

/** Envoi d'un livre à une liseuse reconnue. */
export interface SendTarget {
  /** Accès de la liseuse. */
  id: number;
  pending: boolean;
  /** Demande d'envoi en attente : epoch en secondes. */
  queued_at: number | null;
  /** Dernière réception : epoch en secondes. */
  received_at: number | null;
}

/** L'identifiant est écrit dans la requête : les conditions servent dans des requêtes à paramètres anonymes. */
function literal(view: number): string {
  if (!Number.isSafeInteger(view)) throw new Error('Accès de liseuse invalide.');
  return String(view);
}

/** Marqué sans attente nommée : le livre va à la première liseuse servie. `b` : préfixe de l'entrée (« b. » ou rien). */
const firstServed = (b: string): string =>
  `(${b}sync_enabled = 1 AND ${b}id NOT IN (SELECT entry_id FROM book_send_targets WHERE queued_at IS NOT NULL))`;

/** Condition sur une entrée : livre que cette liseuse doit recevoir. C'est tout ce que son catalogue lui montre. */
export function offeredTo(view: DeviceView, b = ''): string {
  if (view === null) return `((${b}open_since IS NOT NULL AND (${b}sync_enabled = 1 OR ${b}${STILL_OPEN})) OR ${firstServed(b)})`;
  return `(${b}id IN (SELECT entry_id FROM book_send_targets WHERE token_id = ${literal(view)} AND queued_at IS NOT NULL) OR ${firstServed(b)})`;
}

/** Date (ms) de la demande d'envoi à cette liseuse. */
export function queuedAt(view: DeviceView, b = ''): string {
  if (view === null) return `${b}open_since`;
  return `COALESCE((SELECT t.queued_at FROM book_send_targets t WHERE t.entry_id = ${b}id AND t.token_id = ${literal(view)}), ${b}open_since)`;
}

const PENDING = `EXISTS (SELECT 1 FROM book_send_targets t WHERE t.entry_id = library_entries.id AND t.queued_at IS NOT NULL)`;

/** Le livre va-t-il à la première liseuse servie ? `undefined` s'il n'est pas visible. */
function isFirstServed(db: Db, userId: number, entryId: number): boolean | undefined {
  const entry = db
    .prepare<[number, number], { first_served: number }>(`SELECT ${firstServed('')} AS first_served FROM library_entries WHERE ${VISIBLE_ENTRY}`)
    .get(entryId, userId);
  return entry && entry.first_served === 1;
}

/**
 * Marque un livre visible à envoyer à ces liseuses reconnues, ou, avec `null`, à « Toutes » : celles associées à cet instant et
 * la première non reconnue qui synchronise. Les attentes déjà là restent. Sans liseuse reconnue, il ira à la première servie. `false` si
 * le livre n'est pas visible ; `404` si une liseuse n'est pas à ce compte. À appeler dans une transaction.
 */
export function queueSend(db: Db, userId: number, entryId: number, tokenIds: readonly number[] | null, now = Date.now()): boolean {
  const known = db.prepare<[number], { id: number }>('SELECT id FROM device_tokens WHERE user_id = ?').all(userId).map(({ id }) => id);
  if (tokenIds?.some((id) => !known.includes(id))) throw new HttpError(404, 'send.unknownDevice');
  const wasFirstServed = isFirstServed(db, userId, entryId);
  if (wasFirstServed === undefined) return false;
  // Envoi précédent à « Toutes » qu'aucune liseuse non reconnue n'a pris : il ne change pas, et ne revit pas s'il a expiré.
  const openSince = tokenIds
    ? `CASE WHEN @wasFirstServed = 0 AND (sync_enabled = 1 OR ${STILL_OPEN}) THEN open_since END`
    : 'CASE WHEN sync_enabled = 1 THEN COALESCE(open_since, @now) ELSE @now END';
  db.prepare(`UPDATE library_entries SET open_since = ${openSince}, sync_enabled = 1, updated_at = datetime('now') WHERE id = @entryId`)
    .run({ entryId, now, wasFirstServed: Number(wasFirstServed) });
  const add = db.prepare(
    `INSERT INTO book_send_targets (entry_id, token_id, queued_at) VALUES (?, ?, ?)
     ON CONFLICT (entry_id, token_id) DO UPDATE SET queued_at = COALESCE(queued_at, excluded.queued_at)`,
  );
  for (const id of new Set(tokenIds ?? known)) add.run(entryId, id, now);
  return true;
}

/** Annule l'envoi à ces liseuses, ou à toutes avec `null`. `false` si le livre n'est pas visible. À appeler dans une transaction. */
export function cancelSend(db: Db, userId: number, entryId: number, tokenIds: readonly number[] | null): boolean {
  const wasFirstServed = isFirstServed(db, userId, entryId);
  if (wasFirstServed === undefined) return false;
  const chosen = `entry_id = @entryId AND queued_at IS NOT NULL AND (@tokens IS NULL OR token_id IN (SELECT value FROM json_each(@tokens)))`;
  const params = { entryId, tokens: tokenIds && JSON.stringify(tokenIds) };
  // Ce qui a déjà été reçu reste connu.
  db.prepare(`UPDATE book_send_targets SET queued_at = NULL WHERE ${chosen} AND received_at IS NOT NULL`).run(params);
  db.prepare(`DELETE FROM book_send_targets WHERE ${chosen}`).run(params);
  db.prepare(
    `UPDATE library_entries SET sync_enabled = 0, open_since = NULL
      WHERE id = @entryId AND (@everywhere OR (sync_enabled = 1 AND NOT @wasFirstServed AND NOT ${PENDING}))`,
  ).run({ entryId, everywhere: Number(tokenIds === null), wasFirstServed: Number(wasFirstServed) });
  db.prepare("UPDATE library_entries SET updated_at = datetime('now') WHERE id = ?").run(entryId);
  return true;
}

/**
 * Le livre est arrivé en entier sur cette liseuse : elle seule cesse de l'attendre. `updated_at` n'est volontairement pas
 * touché (il alimente `updated` et `Last-Modified`, or le fichier n'a pas changé). `false` si le livre n'est pas visible, ou
 * si l'accès de la liseuse a été révoqué entre-temps. À appeler dans une transaction.
 */
export function recordArrival(db: Db, userId: number, entryId: number, view: DeviceView): boolean {
  const wasFirstServed = isFirstServed(db, userId, entryId);
  if (wasFirstServed === undefined) return false;
  if (view !== null) {
    const { changes } = db
      .prepare(
        `INSERT INTO book_send_targets (entry_id, token_id, received_at)
         SELECT ?, id, unixepoch() FROM device_tokens WHERE id = ? AND user_id = ?
         ON CONFLICT (entry_id, token_id) DO UPDATE SET queued_at = NULL, received_at = excluded.received_at`,
      )
      .run(entryId, view, userId);
    if (changes === 0) return false;
  }
  db.prepare(
    `UPDATE library_entries
        SET sent_at = datetime('now'),
            open_since = CASE WHEN @unrecognized OR @wasFirstServed THEN NULL ELSE open_since END,
            sync_enabled = sync_enabled AND ${PENDING}
      WHERE id = @entryId`,
  ).run({ entryId, unrecognized: Number(view === null), wasFirstServed: Number(wasFirstServed) });
  return true;
}

/** Envois de chaque livre du compte aux liseuses reconnues ; les livres sans envoi n'y figurent pas. */
export function mapSendTargets(db: Db, userId: number, entryIds: readonly number[]): Map<number, SendTarget[]> {
  const map = new Map<number, SendTarget[]>();
  const rows = db
    .prepare<[number, string], Omit<SendTarget, 'pending'> & { entry_id: number }>(
      `SELECT t.entry_id, t.token_id AS id, t.queued_at / 1000 AS queued_at, t.received_at
         FROM book_send_targets t JOIN library_entries e ON e.id = t.entry_id
        WHERE e.user_id = ? AND t.entry_id IN (SELECT value FROM json_each(?)) ORDER BY t.entry_id, t.token_id`,
    )
    .all(userId, JSON.stringify(entryIds));
  for (const { entry_id: entryId, ...target } of rows) {
    map.set(entryId, [...(map.get(entryId) ?? []), { ...target, pending: target.queued_at !== null }]);
  }
  return map;
}

/** Dates (ms) des demandes d'envoi à cette liseuse, pour les livres de son catalogue. */
export function mapQueuedAt(db: Db, userId: number, entryIds: readonly number[], view: DeviceView): Map<number, number> {
  const rows = db
    .prepare<[number, string], { id: number; queued_at: number | null }>(
      `SELECT e.id, ${queuedAt(view, 'e.')} AS queued_at FROM library_entries e
        WHERE e.user_id = ? AND e.id IN (SELECT value FROM json_each(?))`,
    )
    .all(userId, JSON.stringify(entryIds));
  return new Map(rows.map((row) => [row.id, row.queued_at ?? 0]));
}

/** Dernier choix du compte, sans les liseuses disparues ; `null` : toutes. */
export function lastSendChoice(db: Db, userId: number): number[] | null {
  const row = db
    .prepare<[number], { ids: string | null }>(
      `SELECT (SELECT json_group_array(t.id) FROM device_tokens t
                WHERE t.user_id = u.id AND t.id IN (SELECT value FROM json_each(u.send_choice))) AS ids
         FROM users u WHERE u.id = ? AND u.send_choice IS NOT NULL`,
    )
    .get(userId);
  const ids = row?.ids ? (JSON.parse(row.ids) as number[]) : [];
  return ids.length > 0 ? ids : null;
}

export function saveSendChoice(db: Db, userId: number, tokenIds: readonly number[] | null): void {
  const choice = tokenIds && JSON.stringify([...new Set(tokenIds)]);
  db.prepare('UPDATE users SET send_choice = ? WHERE id = ? AND send_choice IS NOT ?').run(choice, userId, choice);
}
