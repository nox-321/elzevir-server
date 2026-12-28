import type { Db } from '../db.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { LIBRARY, recognizedFiles } from './library.js';

/** Surlignages et notes conservés par compte. */
export const MAX_ANNOTATIONS_PER_USER = 50_000;

export interface AnnotationInput {
  text: string | null;
  note: string | null;
  chapter: string | null;
  page: string | null;
  /** `AAAA-MM-JJ HH:MM:SS`, à l'heure de la liseuse. */
  created_at: string | null;
}

/** Tous les surlignages d'un livre sur une liseuse, ses copies réunies. */
export interface AnnotatedBook {
  /** Empreinte partielle, en minuscules. */
  book: string;
  state: string;
  annotations: AnnotationInput[];
}

export interface Annotation extends AnnotationInput {
  id: number;
  book_id: number;
}

export interface AnnotationBook {
  id: number;
  title: string;
  authors: Array<{ name: string }>;
}

interface Row extends Annotation {
  source_id: number;
  title: string;
  authors_json: string;
}

/**
 * Empreinte → livre visible du compte ; une empreinte commune à plusieurs livres n'y est pas. `edition` : doublon fusionné avec
 * ce livre dont elle est la seule. Paramètre `@userId`.
 */
export const FINGERPRINTS = `(SELECT partial_md5, MIN(id) AS id, CASE WHEN COUNT(edition) = COUNT(*) THEN MIN(edition) END AS edition FROM (${recognizedFiles('b.user_id = @userId')})
  WHERE partial_md5 IS NOT NULL GROUP BY partial_md5 HAVING COUNT(DISTINCT id) = 1)`;

const passageKey = ({ text, created_at }: Pick<AnnotationInput, 'text' | 'created_at'>): string => JSON.stringify([text, created_at]);

/** Accents et casse ignorés. */
export const foldText = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .toLowerCase();

/**
 * Surlignages et notes venus des liseuses, sens unique. **Toutes** les méthodes exigent `userId` et filtrent dessus : même
 * d'un livre partagé, chacun ne voit que les siens.
 *
 * Une source réunit ce qu'une liseuse a envoyé d'un livre. Le nouvel envoi de cette liseuse la remplace, sauf si le livre
 * l'avait quittée entre-temps (`state` à `NULL`) : revenu sans ses surlignages, il ne doit pas les effacer.
 */
export class AnnotationsRepo {
  constructor(
    private readonly db: Db,
    private readonly maxPerUser = MAX_ANNOTATIONS_PER_USER,
  ) {}

  /** Empreinte → `state` du dernier envoi de cette liseuse, pour les livres qu'elle a encore. */
  states(userId: number, deviceId: string): Record<string, string> {
    const rows = this.db
      .prepare<[number, string], { partial_md5: string; state: string }>(
        'SELECT partial_md5, state FROM annotation_sources WHERE user_id = ? AND device_id = ? AND state IS NOT NULL ORDER BY partial_md5',
      )
      .all(userId, deviceId);
    return Object.fromEntries(rows.map((row) => [row.partial_md5, row.state]));
  }

  /** Après un inventaire : fige ce que cette liseuse a envoyé des livres qu'elle n'a plus. */
  detachMissing(userId: number, deviceId: string, inventoryId: number): void {
    this.db
      .prepare(
        `WITH fingerprints AS MATERIALIZED ${FINGERPRINTS},
              present AS MATERIALIZED (
                SELECT f.id FROM fingerprints f JOIN device_inventory_books i ON i.partial_md5 = f.partial_md5 WHERE i.inventory_id = @inventoryId)
         UPDATE annotation_sources SET state = NULL
          WHERE user_id = @userId AND device_id = @deviceId AND state IS NOT NULL
            AND partial_md5 NOT IN (SELECT partial_md5 FROM device_inventory_books WHERE inventory_id = @inventoryId)
            AND NOT EXISTS (SELECT 1 FROM fingerprints f JOIN present p ON p.id = f.id WHERE f.partial_md5 = annotation_sources.partial_md5)`,
      )
      .run({ userId, deviceId, inventoryId });
  }

  /**
   * Fige ce que cette liseuse a envoyé de ces livres. Elle réunit les copies d'un livre : quand l'une d'elles, venue d'un doublon
   * fusionné, la quitte, le prochain envoi ne contiendra plus ses surlignages et ne doit pas les effacer.
   */
  detach(userId: number, deviceId: string, bookIds: readonly number[]): void {
    if (bookIds.length === 0) return;
    this.db
      .prepare(
        `UPDATE annotation_sources SET state = NULL
          WHERE user_id = @userId AND device_id = @deviceId AND state IS NOT NULL
            AND partial_md5 IN (SELECT partial_md5 FROM ${FINGERPRINTS} WHERE id IN (SELECT value FROM json_each(@books)))`,
      )
      .run({ userId, deviceId, books: JSON.stringify(bookIds) });
  }

  /** Passages et notes de chaque livre du compte, une citation commune à deux liseuses comptée deux fois. */
  countByBook(userId: number): Map<number, number> {
    const rows = this.db
      .prepare<{ userId: number }, { id: number; total: number }>(
        `WITH fingerprints AS MATERIALIZED ${FINGERPRINTS}
         SELECT f.id, COUNT(*) AS total FROM annotation_sources s JOIN fingerprints f ON f.partial_md5 = s.partial_md5
           JOIN annotations a ON a.source_id = s.id WHERE s.user_id = @userId GROUP BY f.id`,
      )
      .all({ userId });
    return new Map(rows.map(({ id, total }) => [id, total]));
  }

  /** Enregistre l'envoi d'une liseuse et retourne les empreintes laissées de côté : aucun livre du compte, ou plusieurs. */
  replace(userId: number, deviceId: string, books: AnnotatedBook[], receivedAt: number): string[] {
    const run = this.db.transaction((): string[] => {
      const known = new Map(
        this.db
          .prepare<{ userId: number }, { partial_md5: string; id: number }>(`SELECT partial_md5, id FROM ${FINGERPRINTS}`)
          .all({ userId })
          .map((row) => [row.partial_md5, row.id]),
      );
      const sources = this.db
        .prepare<[number, string], { id: number; partial_md5: string; state: string | null }>(
          'SELECT id, partial_md5, state FROM annotation_sources WHERE user_id = ? AND device_id = ?',
        )
        .all(userId, deviceId);
      const byBook = new Map<number, typeof sources>();
      for (const source of sources) {
        const id = known.get(source.partial_md5);
        if (id !== undefined) byBook.set(id, [...(byBook.get(id) ?? []), source]);
      }

      const removeSource = this.db.prepare('DELETE FROM annotation_sources WHERE id = ?');
      const addSource = this.db.prepare(
        'INSERT INTO annotation_sources (user_id, device_id, partial_md5, state, received_at) VALUES (?, ?, ?, ?, ?)',
      );
      const add = this.db.prepare(
        'INSERT INTO annotations (source_id, position, text, note, chapter, page, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      const ignored: string[] = [];
      const done = new Set<number>();
      for (const { book, state, annotations } of books) {
        const id = known.get(book);
        if (id === undefined || done.has(id)) {
          ignored.push(book);
          continue;
        }
        done.add(id);
        for (const source of byBook.get(id) ?? []) {
          if (source.state === null) this.absorb(source.id, annotations);
          else removeSource.run(source.id);
        }
        const sourceId = addSource.run(userId, deviceId, book, state, receivedAt).lastInsertRowid;
        annotations.forEach((item, position) => add.run(sourceId, position, item.text, item.note, item.chapter, item.page, item.created_at));
      }

      const { total } = this.db
        .prepare<[number], { total: number }>(
          'SELECT COUNT(*) AS total FROM annotations a JOIN annotation_sources s ON s.id = a.source_id WHERE s.user_id = ?',
        )
        .get(userId) ?? { total: 0 };
      if (total > this.maxPerUser) throw new HttpError(403, msg('annotations.quota', { max: this.maxPerUser }));
      return ignored;
    });
    return run.immediate();
  }

  /** Le livre est revenu : ce qui y figure encore suit de nouveau la liseuse, le reste est gardé. */
  private absorb(sourceId: number, annotations: AnnotationInput[]): void {
    const back = new Set(annotations.map(passageKey));
    const remove = this.db.prepare('DELETE FROM annotations WHERE id = ?');
    for (const row of this.db
      .prepare<[number], { id: number; text: string | null; created_at: string | null }>('SELECT id, text, created_at FROM annotations WHERE source_id = ?')
      .all(sourceId)) {
      if (back.has(passageKey(row))) remove.run(row.id);
    }
    this.db.prepare('DELETE FROM annotation_sources WHERE id = ? AND NOT EXISTS (SELECT 1 FROM annotations WHERE source_id = ?)').run(sourceId, sourceId);
  }

  /**
   * Citations des livres visibles, livre par livre (celui annoté en dernier d'abord), dans l'ordre du texte. Une citation
   * présente sur plusieurs liseuses n'est donnée qu'une fois. `query` porte sur le texte, la note, le chapitre, le titre et
   * les auteurs ; tous ses mots doivent s'y trouver.
   */
  list(userId: number, { bookId, query }: { bookId?: number | undefined; query?: string | undefined } = {}): {
    books: AnnotationBook[];
    items: Annotation[];
  } {
    const rows = this.db
      .prepare<{ userId: number; bookId: number | null }, Row>(
        `WITH fingerprints AS MATERIALIZED ${FINGERPRINTS}
         SELECT a.id, a.source_id, f.id AS book_id, a.text, a.note, a.chapter, a.page, a.created_at, b.title, b.authors_json
           FROM annotation_sources s
           JOIN fingerprints f ON f.partial_md5 = s.partial_md5
           JOIN ${LIBRARY} b ON b.id = f.id AND b.user_id = s.user_id
           JOIN annotations a ON a.source_id = s.id
          WHERE s.user_id = @userId AND (@bookId IS NULL OR f.id = @bookId)
          ORDER BY s.state IS NULL, s.received_at DESC, s.id DESC, a.position`,
      )
      .all({ userId, bookId: bookId ?? null });

    const words = foldText(query ?? '').split(' ').filter(Boolean);
    const groups = new Map<number, { book: AnnotationBook; items: Annotation[]; latest: string; seen: Map<string, number> }>();
    for (const { source_id: sourceId, title, authors_json: authorsJson, ...item } of rows) {
      let group = groups.get(item.book_id);
      if (!group) {
        const authors = (JSON.parse(authorsJson) as Array<{ name: string }>).map(({ name }) => ({ name }));
        group = { book: { id: item.book_id, title, authors }, items: [], latest: '', seen: new Map() };
        groups.set(item.book_id, group);
      }
      const key = JSON.stringify([item.text, item.note]);
      const first = group.seen.get(key);
      if (first !== undefined && first !== sourceId) continue;
      group.seen.set(key, sourceId);
      if ((item.created_at ?? '') > group.latest) group.latest = item.created_at ?? '';
      if (words.length > 0) {
        const { book } = group;
        const content = foldText([item.text, item.note, item.chapter, book.title, ...book.authors.map(({ name }) => name)].join(' '));
        if (!words.every((word) => content.includes(word))) continue;
      }
      group.items.push(item);
    }
    const sorted = [...groups.values()]
      .filter(({ items }) => items.length > 0)
      .sort((a, b) => (a.latest === b.latest ? b.book.id - a.book.id : a.latest < b.latest ? 1 : -1));
    return { books: sorted.map(({ book }) => book), items: sorted.flatMap(({ items }) => items) };
  }
}
