import type { Db } from '../db.js';
import { md5String } from '../epub/hash.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { foldText } from '../lib/fold.js';
import { HighlightsRepo, type DeviceHighlight, type SiteHighlight } from './highlights.js';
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

/** Ce qu'une liseuse envoie d'un surlignage, depuis le module 1.6.1 pour les derniers champs. */
export interface ReceivedAnnotation extends AnnotationInput, DeviceHighlight {
  created_at: string | null;
  note: string | null;
  drawer: string | null;
}

/** Tous les surlignages d'un livre sur une liseuse, ses copies réunies. */
export interface AnnotatedBook {
  /** Empreinte partielle, en minuscules. */
  book: string;
  state: string;
  annotations: ReceivedAnnotation[];
}

export interface Annotation extends AnnotationInput {
  /** Le même d'un envoi à l'autre. */
  id: string;
  book_id: number;
  /** Fait dans le lecteur web, ou sur une liseuse. */
  source: 'site' | 'device';
  color: string | null;
  drawer: string | null;
  /** Peut être modifié depuis le site. Un surlignage envoyé par un ancien module ne se retrouverait pas sur la liseuse. */
  can_edit: boolean;
}

/** De quoi retrouver un surlignage dans le livre. */
export interface PlacedAnnotation extends Annotation {
  cfi: string | null;
  pos0: string | null;
  pos1: string | null;
}

export interface AnnotationBook {
  id: number;
  title: string;
  authors: Array<{ name: string }>;
}

interface Row extends AnnotationInput {
  row_id: number;
  source_id: number;
  device_id: string;
  is_live: number;
  book_id: number;
  /** `books.id` */
  file_id: number;
  color: string | null;
  drawer: string | null;
  pos0: string | null;
  pos1: string | null;
  site_id: number | null;
  title: string;
  authors_json: string;
}

/**
 * Empreinte → livre visible du compte ; une empreinte commune à plusieurs livres n'y est pas. `edition` : doublon fusionné avec
 * ce livre dont elle est la seule. Paramètre `@userId`.
 */
export const FINGERPRINTS = `(SELECT partial_md5, MIN(id) AS id, CASE WHEN COUNT(edition) = COUNT(*) THEN MIN(edition) END AS edition FROM (${recognizedFiles('b.user_id = @userId')})
  WHERE partial_md5 IS NOT NULL GROUP BY partial_md5 HAVING COUNT(DISTINCT id) = 1)`;

/** Numéro du fichier d'un XPointer, à partir de 1. */
const fragmentOf = (pos0: string | null): number | null => (pos0 === null ? null : Number(/^\/body\/DocFragment(?:\[(\d+)\])?/.exec(pos0)?.[1] ?? 1));

const dateTime = (epoch: number): string => new Date(epoch * 1000).toISOString().slice(0, 19).replace('T', ' ');

const passageKey = ({ text, created_at }: Pick<AnnotationInput, 'text' | 'created_at'>): string => JSON.stringify([text, created_at]);

/**
 * Surlignages et notes venus des liseuses, réunis à ceux du site (`HighlightsRepo`) pour l'affichage. **Toutes** les méthodes exigent `userId` et filtrent dessus : même
 * d'un livre partagé, chacun ne voit que les siens.
 *
 * Une source réunit ce qu'une liseuse a envoyé d'un livre. Le nouvel envoi de cette liseuse la remplace, sauf si le livre
 * l'avait quittée entre-temps (`state` à `NULL`) : revenu sans ses surlignages, il ne doit pas les effacer.
 */
export class AnnotationsRepo {
  constructor(
    private readonly db: Db,
    private readonly maxPerUser = MAX_ANNOTATIONS_PER_USER,
    private readonly highlights = new HighlightsRepo(db),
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
    const present = new Set(
      this.db
        .prepare<{ userId: number; inventoryId: number }, number>(
          `WITH fingerprints AS MATERIALIZED ${FINGERPRINTS}
           SELECT DISTINCT e.book_id FROM device_inventory_books i JOIN fingerprints f ON f.partial_md5 = i.partial_md5
             JOIN library_entries e ON e.id = f.id WHERE i.inventory_id = @inventoryId`,
        )
        .pluck()
        .all({ userId, inventoryId }),
    );
    this.highlights.release(userId, deviceId, (bookId) => !present.has(bookId));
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
    const books = new Set(
      this.db.prepare<[string], number>('SELECT book_id FROM library_entries WHERE id IN (SELECT value FROM json_each(?))').pluck().all(JSON.stringify(bookIds)),
    );
    this.highlights.release(userId, deviceId, (bookId) => books.has(bookId));
  }

  /** Passages et notes de chaque livre du compte, une citation commune à deux liseuses comptée deux fois. */
  countByBook(userId: number): Map<number, number> {
    const rows = this.db
      .prepare<{ userId: number }, { id: number; total: number }>(
        `WITH fingerprints AS MATERIALIZED ${FINGERPRINTS}
         SELECT id, COUNT(*) AS total FROM (
           SELECT f.id FROM annotation_sources s JOIN fingerprints f ON f.partial_md5 = s.partial_md5
             JOIN annotations a ON a.source_id = s.id WHERE s.user_id = @userId AND a.site_id IS NULL
           UNION ALL
           SELECT e.id FROM site_highlights h JOIN library_entries e ON e.book_id = h.book_id AND e.user_id = h.user_id
            WHERE h.user_id = @userId AND h.deleted_at IS NULL)
          GROUP BY id`,
      )
      .all({ userId });
    return new Map(rows.map(({ id, total }) => [id, total]));
  }

  /** Enregistre l'envoi d'une liseuse et retourne les empreintes laissées de côté : aucun livre du compte, ou plusieurs. */
  replace(userId: number, deviceId: string, books: AnnotatedBook[], receivedAt: number): string[] {
    const run = this.db.transaction((): string[] => {
      const known = new Map(
        this.db
          .prepare<{ userId: number }, { partial_md5: string; id: number; book_id: number }>(
            `SELECT f.partial_md5, f.id, e.book_id FROM ${FINGERPRINTS} f JOIN library_entries e ON e.id = f.id`,
          )
          .all({ userId })
          .map((row) => [row.partial_md5, row]),
      );
      const sources = this.db
        .prepare<[number, string], { id: number; partial_md5: string; state: string | null }>(
          'SELECT id, partial_md5, state FROM annotation_sources WHERE user_id = ? AND device_id = ?',
        )
        .all(userId, deviceId);
      const byBook = new Map<number, typeof sources>();
      for (const source of sources) {
        const id = known.get(source.partial_md5)?.id;
        if (id !== undefined) byBook.set(id, [...(byBook.get(id) ?? []), source]);
      }

      const removeSource = this.db.prepare('DELETE FROM annotation_sources WHERE id = ?');
      const addSource = this.db.prepare(
        'INSERT INTO annotation_sources (user_id, device_id, partial_md5, state, received_at) VALUES (?, ?, ?, ?, ?)',
      );
      const add = this.db.prepare(
        `INSERT INTO annotations (source_id, position, text, note, chapter, page, created_at, pos0, pos1, color, drawer, site_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const ignored: string[] = [];
      const done = new Set<number>();
      for (const { book, state, annotations } of books) {
        const found = known.get(book);
        if (found === undefined || done.has(found.id)) {
          ignored.push(book);
          continue;
        }
        const { id, book_id: bookId } = found;
        done.add(id);
        for (const source of byBook.get(id) ?? []) {
          if (source.state === null) this.absorb(source.id, annotations);
          else removeSource.run(source.id);
        }
        const sourceId = addSource.run(userId, deviceId, book, state, receivedAt).lastInsertRowid;
        const links = this.highlights.reconcile(userId, deviceId, bookId, annotations);
        annotations.forEach((item, position) =>
          add.run(sourceId, position, item.text, item.note, item.chapter, item.page, item.created_at, item.pos0, item.pos1, item.color, item.drawer, links[position]),
        );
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

  /** Surlignages des liseuses, corrections du site appliquées, sans les copies de ceux du site. */
  private received(userId: number, bookId: number | undefined): Row[] {
    const rows = this.db
      .prepare<{ userId: number; bookId: number | null }, Row>(
        `WITH fingerprints AS MATERIALIZED ${FINGERPRINTS}
         SELECT a.id AS row_id, a.source_id, s.device_id, s.state IS NOT NULL AS is_live, f.id AS book_id, b.book_id AS file_id, a.text, a.note, a.chapter,
                a.page, a.created_at, a.color, a.drawer, a.pos0, a.pos1, a.site_id, b.title, b.authors_json
           FROM annotation_sources s
           JOIN fingerprints f ON f.partial_md5 = s.partial_md5
           JOIN ${LIBRARY} b ON b.id = f.id AND b.user_id = s.user_id
           JOIN annotations a ON a.source_id = s.id
          WHERE s.user_id = @userId AND (@bookId IS NULL OR f.id = @bookId)
          ORDER BY s.state IS NULL, s.received_at DESC, s.id DESC, a.position`,
      )
      .all({ userId, bookId: bookId ?? null });
    const edits = this.highlights.edits(userId, bookId === undefined ? undefined : rows[0]?.file_id);
    return rows.flatMap((row) => {
      if (row.site_id !== null) return [];
      const edit = row.is_live ? edits.get(HighlightsRepo.keyOf(row.file_id, row.device_id, row)) : undefined;
      if (!edit) return [row];
      return edit.action === 'delete' ? [] : [{ ...row, note: edit.note, color: edit.color ?? row.color }];
    });
  }

  /**
   * Citations des livres visibles, livre par livre (celui annoté en dernier d'abord), dans l'ordre du texte. Une citation
   * présente sur plusieurs liseuses n'est donnée qu'une fois. `query` porte sur le texte, la note, le chapitre, le titre et
   * les auteurs ; tous ses mots doivent s'y trouver.
   */
  list(userId: number, { bookId, query }: { bookId?: number | undefined; query?: string | undefined } = {}): {
    books: AnnotationBook[];
    items: PlacedAnnotation[];
  } {
    const words = foldText(query ?? '').split(' ').filter(Boolean);
    const groups = new Map<number, { book: AnnotationBook; items: PlacedAnnotation[]; latest: string; seen: Map<string, number> }>();
    const groupOf = (id: number, title: string, authorsJson: string) => {
      let group = groups.get(id);
      if (!group) {
        const authors = (JSON.parse(authorsJson) as Array<{ name: string }>).map(({ name }) => ({ name }));
        group = { book: { id, title, authors }, items: [], latest: '', seen: new Map() };
        groups.set(id, group);
      }
      return group;
    };
    for (const row of this.received(userId, bookId)) {
      const group = groupOf(row.book_id, row.title, row.authors_json);
      const key = JSON.stringify([row.text, row.note]);
      const first = group.seen.get(key);
      if (first !== undefined && first !== row.source_id) continue;
      group.seen.set(key, row.source_id);
      group.items.push(toAnnotation(row));
    }
    for (const row of this.madeOnSite(userId, bookId)) insertInOrder(groupOf(row.entry_id, row.title, row.authors_json).items, toSiteAnnotation(row));

    for (const group of groups.values()) {
      group.latest = group.items.reduce((latest, item) => ((item.created_at ?? '') > latest ? item.created_at! : latest), '');
      if (words.length === 0) continue;
      const { book } = group;
      group.items = group.items.filter((item) => {
        const content = foldText([item.text, item.note, item.chapter, book.title, ...book.authors.map(({ name }) => name)].join(' '));
        return words.every((word) => content.includes(word));
      });
    }
    const sorted = [...groups.values()]
      .filter(({ items }) => items.length > 0)
      .sort((a, b) => (a.latest === b.latest ? b.book.id - a.book.id : a.latest < b.latest ? 1 : -1));
    return { books: sorted.map(({ book }) => book), items: sorted.flatMap(({ items }) => items) };
  }

  private madeOnSite(userId: number, bookId: number | undefined): SiteRow[] {
    return this.db
      .prepare<{ userId: number; bookId: number | null }, SiteRow>(
        `SELECT h.*, b.id AS entry_id, b.title, b.authors_json FROM site_highlights h
           JOIN ${LIBRARY} b ON b.book_id = h.book_id AND b.user_id = h.user_id
          WHERE h.user_id = @userId AND h.deleted_at IS NULL AND b.deleted_at IS NULL AND (@bookId IS NULL OR b.id = @bookId)
          ORDER BY h.section, h.fraction, h.id`,
      )
      .all({ userId, bookId: bookId ?? null });
  }

  /**
   * Corrige (`set`) ou supprime (`null`) depuis le site un surlignage venu d'une liseuse, et ses copies identiques sur les autres.
   * `undefined` s'il n'existe plus ; `409` si la liseuse ne pourrait pas le retrouver.
   */
  edit(userId: number, bookId: number, id: string, set: { note?: string | null | undefined; color?: string | undefined } | null): true | undefined {
    const run = this.db.transaction((): true | undefined => {
      const rows = this.received(userId, bookId);
      const target = rows.find((row) => idOf(row) === id);
      if (!target) return undefined;
      for (const row of rows) {
        if (row.text !== target.text || row.note !== target.note || (row !== target && row.source_id === target.source_id)) continue;
        if (row.is_live && row.pos0 === null) {
          if (row !== target) continue;
          throw new HttpError(409, 'annotations.oldModule');
        }
        const next = set && { note: set.note === undefined ? row.note : set.note, color: set.color ?? row.color };
        // Une note posée sur une page n'est plus rien sans son texte.
        const values = next && row.text === null && next.note === null ? null : next;
        if (row.is_live) {
          const stored = this.db.prepare<[number], { note: string | null; color: string | null }>('SELECT note, color FROM annotations WHERE id = ?').get(row.row_id)!;
          this.highlights.editAnnotation(userId, row.file_id, row.device_id, { ...row, ...stored }, values);
        } else if (values) this.db.prepare('UPDATE annotations SET note = ?, color = ? WHERE id = ?').run(values.note, values.color, row.row_id);
        else this.db.prepare('DELETE FROM annotations WHERE id = ?').run(row.row_id);
      }
      return true;
    });
    return run.immediate();
  }
}

type SiteRow = SiteHighlight & { entry_id: number; title: string; authors_json: string };

/** `site_…` pour un surlignage du site ; ceux d'une liseuse n'ont pas d'identifiant : leur place et leur date en tiennent lieu. */
const SITE_PREFIX = 'site_';
export const siteUuid = (id: string): string | null => (id.startsWith(SITE_PREFIX) ? id.slice(SITE_PREFIX.length) : null);
const idOf = (row: Row): string => md5String(JSON.stringify([row.device_id, row.pos0, row.pos1, row.created_at, row.text, row.pos0 === null ? row.row_id : null]));

function toAnnotation(row: Row): PlacedAnnotation {
  const { book_id, text, note, chapter, page, created_at, color, drawer, pos0, pos1 } = row;
  return { id: idOf(row), book_id, source: 'device', text, note, chapter, page, created_at, color, drawer, can_edit: pos0 !== null || !row.is_live, cfi: null, pos0, pos1 };
}

function toSiteAnnotation(row: SiteRow): PlacedAnnotation & { section: number } {
  const { entry_id, uuid, text, note, chapter, created_at, color, drawer, cfi, pos0, pos1, section } = row;
  return {
    id: `${SITE_PREFIX}${uuid}`, book_id: entry_id, source: 'site', text, note, chapter, page: null, created_at: dateTime(created_at), color, drawer, can_edit: true,
    cfi, pos0, pos1, section,
  };
}

/** Avant le premier surlignage de liseuse d'un chapitre suivant ; à la fin si rien ne les situe. */
function insertInOrder(items: PlacedAnnotation[], { section, ...item }: PlacedAnnotation & { section: number }): void {
  const at = items.findIndex((other) => other.source === 'device' && (fragmentOf(other.pos0) ?? 0) > section);
  if (at < 0) items.push(item);
  else items.splice(at, 0, item);
}
