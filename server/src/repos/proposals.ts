import type { Db } from '../db.js';
import type { Author } from '../epub/types.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { DEVICE_FIELDS, comparable, currentValues, type DeviceField, type DeviceValues } from '../library/fields.js';
import { FINGERPRINTS } from './annotations.js';
import { LIBRARY } from './library.js';

/** Valeurs venues des liseuses gardées par compte, traitées ou non. */
const MAX_PER_USER = 50_000;

/** Tout ce qui a été modifié sur la liseuse pour un livre : un champ absent n'y est plus modifié. */
export interface DeviceCard {
  /** Empreinte partielle, en minuscules. */
  book: string;
  state: string;
  fields: DeviceValues;
}

export interface Proposal {
  id: number;
  field: DeviceField;
  /** Valeur actuelle de la fiche ; auteurs : liste de noms. */
  before: unknown;
  after: unknown;
}

/** Propositions d'une liseuse pour un livre. */
export interface ProposalGroup {
  book: { id: number; title: string; can_edit: boolean };
  /** `null` : liseuse oubliée depuis. */
  device: string | null;
  received_at: number;
  proposals: Proposal[];
}

interface Row {
  id: number;
  entry_id: number;
  book_id: number;
  device_id: string;
  device: string | null;
  field: DeviceField;
  value: string;
  received_at: number;
  title: string;
  authors_json: string;
  series: string | null;
  series_index: number | null;
  language: string | null;
  description: string | null;
  can_edit: number;
}

/** Propositions `p` à montrer au compte `@userId`. Un tome sans série attend celle-ci : une fiche ne sait pas l'enregistrer. */
const SHOWN = `FROM metadata_proposals p JOIN ${LIBRARY} b ON b.book_id = p.book_id AND b.user_id = p.user_id
  WHERE p.user_id = @userId AND p.pending AND b.deleted_at IS NULL
    AND (p.field != 'series_index' OR b.series IS NOT NULL OR EXISTS (
      SELECT 1 FROM metadata_proposals s
       WHERE s.user_id = p.user_id AND s.book_id = p.book_id AND s.device_id = p.device_id AND s.field = 'series' AND s.pending))`;

/**
 * Modifications faites sur les liseuses. Rien n'est écrasé : chacune est une proposition, à accepter ou à ignorer. **Toutes** les
 * méthodes exigent `userId` et filtrent dessus : même d'un livre partagé, chacun ne voit que ce qui vient de ses liseuses.
 */
export class ProposalsRepo {
  constructor(
    private readonly db: Db,
    private readonly maxPerUser = MAX_PER_USER,
  ) {}

  /** État du dernier envoi de cette liseuse, par empreinte. */
  states(userId: number, deviceId: string): Record<string, string> {
    const rows = this.db
      .prepare<[number, string], { partial_md5: string; state: string }>('SELECT partial_md5, state FROM metadata_states WHERE user_id = ? AND device_id = ?')
      .all(userId, deviceId);
    return Object.fromEntries(rows.map(({ partial_md5: book, state }) => [book, state]));
  }

  /** Enregistre l'envoi d'une liseuse. Renvoie les empreintes qui ne désignent aucun livre reconnu du compte : rien n'en est gardé. */
  receive(userId: number, deviceId: string, cards: DeviceCard[], receivedAt: number): string[] {
    const run = this.db.transaction((): string[] => {
      const known = new Map(
        this.db
          .prepare<{ userId: number }, { partial_md5: string; id: number }>(`SELECT partial_md5, id FROM ${FINGERPRINTS}`)
          .all({ userId })
          .map(({ partial_md5: book, id }) => [book, id]),
      );
      const find = this.db.prepare<[number, number], Row>(`SELECT b.* FROM ${LIBRARY} b WHERE b.user_id = ? AND b.id = ?`);
      const last = this.db.prepare<[number, number, string], { field: DeviceField; value: string }>(
        'SELECT field, value FROM metadata_proposals WHERE user_id = ? AND book_id = ? AND device_id = ?',
      );
      const remove = this.db.prepare('DELETE FROM metadata_proposals WHERE user_id = ? AND book_id = ? AND device_id = ? AND field = ?');
      const add = this.db.prepare(
        'INSERT INTO metadata_proposals (user_id, book_id, device_id, field, value, pending, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      const isIgnored = this.db.prepare('SELECT 1 FROM metadata_ignored WHERE user_id = ? AND book_id = ? AND field = ? AND value = ?');
      const forgetStates = this.db.prepare('DELETE FROM metadata_states WHERE user_id = ? AND device_id = ? AND (book_id = ? OR partial_md5 = ?)');
      const keepState = this.db.prepare('INSERT INTO metadata_states (user_id, device_id, partial_md5, book_id, state) VALUES (?, ?, ?, ?, ?)');

      const ignored: string[] = [];
      const done = new Set<number>();
      for (const { book, state, fields } of cards) {
        const id = known.get(book);
        const row = id === undefined || done.has(id) ? undefined : find.get(userId, id);
        if (!row) {
          ignored.push(book);
          continue;
        }
        done.add(row.id);
        const received = comparable(fields);
        const current = this.valuesOf(row);
        const previous = new Map(last.all(userId, row.book_id, deviceId).map(({ field, value }) => [field, value]));
        for (const field of DEVICE_FIELDS) {
          const value = received[field];
          // Déjà reçue : elle garde sa réponse, même si la fiche a changé depuis.
          if (value !== undefined && value === previous.get(field)) continue;
          if (previous.has(field)) remove.run(userId, row.book_id, deviceId, field);
          if (value === undefined) continue;
          const pending = value !== current[field] && !isIgnored.get(userId, row.book_id, field, value);
          add.run(userId, row.book_id, deviceId, field, value, pending ? 1 : 0, receivedAt);
        }
        forgetStates.run(userId, deviceId, row.book_id, book);
        keepState.run(userId, deviceId, book, row.book_id, state);
      }

      const { total } = this.db.prepare<[number], { total: number }>('SELECT COUNT(*) AS total FROM metadata_proposals WHERE user_id = ?').get(userId)!;
      if (total > this.maxPerUser) throw new HttpError(403, msg('metadata.quota', { max: this.maxPerUser }));
      return ignored;
    });
    return run.immediate();
  }

  count(userId: number): number {
    return this.db.prepare<{ userId: number }, { count: number }>(`SELECT COUNT(*) AS count ${SHOWN}`).get({ userId })!.count;
  }

  /** Propositions en attente, par livre et par liseuse ; les dernières reçues d'abord. */
  list(userId: number): ProposalGroup[] {
    const groups = new Map<string, ProposalGroup>();
    for (const row of this.rows(userId)) {
      const key = `${row.book_id} ${row.device_id}`;
      let group = groups.get(key);
      if (!group) {
        const { entry_id: id, title, can_edit: canEdit } = row;
        group = { book: { id, title, can_edit: canEdit === 1 }, device: row.device, received_at: row.received_at, proposals: [] };
        groups.set(key, group);
      }
      group.received_at = Math.max(group.received_at, row.received_at);
      group.proposals.push({ id: row.id, field: row.field, before: JSON.parse(this.valuesOf(row)[row.field] ?? 'null'), after: JSON.parse(row.value) });
    }
    return [...groups.values()]
      .map((group) => ({ ...group, proposals: group.proposals.sort((a, b) => DEVICE_FIELDS.indexOf(a.field) - DEVICE_FIELDS.indexOf(b.field)) }))
      .sort((a, b) => b.received_at - a.received_at || a.book.title.localeCompare(b.book.title));
  }

  /**
   * Propositions `ids`, toutes en attente, d'un même livre et de champs différents ; sinon refus. Une valeur nouvelle a un autre
   * identifiant : on n'accepte jamais que ce qui a été montré.
   */
  require(userId: number, ids: number[]): { bookId: number; entryId: number; authors: Author[]; series: string | null; values: Map<DeviceField, unknown> } {
    const wanted = new Set(ids);
    const rows = this.rows(userId).filter(({ id }) => wanted.has(id));
    const [first] = rows;
    if (!first || rows.length !== wanted.size) throw new HttpError(409, 'metadata.stale');
    const values = new Map(rows.map(({ field, value }) => [field, JSON.parse(value) as unknown]));
    if (values.size !== rows.length || rows.some(({ book_id: bookId }) => bookId !== first.book_id)) throw new HttpError(400, 'metadata.oneBook');
    return { bookId: first.book_id, entryId: first.entry_id, authors: JSON.parse(first.authors_json) as Author[], series: first.series, values };
  }

  /** Ces valeurs ne seront plus proposées pour ce livre, d'où qu'elles viennent. */
  ignore(userId: number, ids: number[]): void {
    const run = this.db.transaction((): void => {
      const { bookId, values } = this.require(userId, ids);
      for (const [field, value] of values) {
        const json = JSON.stringify(value);
        this.db.prepare('INSERT OR IGNORE INTO metadata_ignored (user_id, book_id, field, value) VALUES (?, ?, ?, ?)').run(userId, bookId, field, json);
        this.db.prepare('UPDATE metadata_proposals SET pending = 0 WHERE user_id = ? AND book_id = ? AND field = ? AND value = ?').run(userId, bookId, field, json);
      }
    });
    run.immediate();
  }

  /** Réponse donnée, même si la fiche enregistrée n'est pas mot pour mot la valeur proposée. */
  settle(userId: number, ids: number[]): void {
    const settle = this.db.prepare('UPDATE metadata_proposals SET pending = 0 WHERE user_id = ? AND id = ?');
    this.db.transaction(() => ids.forEach((id) => settle.run(userId, id)))();
  }

  private rows(userId: number): Row[] {
    return this.db
      .prepare<{ userId: number }, Row>(
        `SELECT p.id, b.id AS entry_id, p.book_id, p.device_id, p.field, p.value, p.received_at, b.title, b.authors_json, b.series, b.series_index,
                b.language, b.description, b.can_edit,
                (SELECT d.name FROM devices d WHERE d.user_id = p.user_id AND lower(d.device_id) = p.device_id) AS device ${SHOWN}`,
      )
      .all({ userId });
  }

  private valuesOf(row: Pick<Row, 'title' | 'authors_json' | 'series' | 'series_index' | 'language' | 'description'>) {
    return currentValues({ ...row, authors: JSON.parse(row.authors_json) as Author[], isbn: null, publisher: null, published_date: null });
  }
}
