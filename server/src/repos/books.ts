import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import type { BookFormat, ReadingDirection } from '../formats.js';
import { HttpError } from '../lib/errors.js';
import type { CoverExtension } from '../epub/cover.js';
import { currentValues } from '../library/fields.js';
import type { Author } from '../epub/types.js';
import { CONCERNED, KNOWN_HASH, LIBRARY, NOW_MS, PRESENT, VISIBLE_ENTRY, type LibraryMode } from './library.js';
import { flagNextVolume } from './next-volume.js';
import {
  cancelSend, lastSendChoice, mapQueuedAt, mapSendTargets, offeredTo, queueSend, queuedAt, recordArrival, saveSendChoice,
  type DeviceView, type SendTarget,
} from './sends.js';
import { SHELF_ORDER, SHELVED } from './shelved.js';
import { findRemoval, liftRemovals, liftRestored, rememberFile, rememberRemovals, rememberRights, type ReceivedFile } from './removals.js';

export const BOOK_STATUSES = ['to_read', 'reading', 'read', 'archived'] as const;
export type BookStatus = (typeof BOOK_STATUSES)[number];

/** Livres reçus d'un autre compte, ou que l'on partage. */
export const SHARE_FILTERS = ['received', 'given'] as const;
export type ShareFilter = (typeof SHARE_FILTERS)[number];

const SHARE_CONDITIONS: Record<ShareFilter, string> = {
  received: 'b.held = 0',
  given: 'b.held = 1 AND (b.shared = 1 OR b.chosen_shares > 0)',
};

/** `pending` : marqué, pas encore parti ; il peut aussi être `present`, si on le renvoie. */
export const DEVICE_FILTERS = ['pending', 'present', 'absent'] as const;
export type DeviceFilter = (typeof DEVICE_FILTERS)[number];

const DEVICE_CONDITIONS: Record<DeviceFilter, string> = {
  pending: 'b.sync_enabled = 1',
  present: PRESENT,
  absent: `NOT ${PRESENT}`,
};

/** Livre vu par un compte (cf. `LIBRARY`). */
export interface BookRow {
  /** Identifiant de l'entrée de bibliothèque : le seul que l'on montre. */
  id: number;
  user_id: number;
  /** Livre commun à tous les comptes, à ne jamais montrer. */
  book_id: number;
  title: string;
  sort_title: string;
  authors_json: string;
  series: string | null;
  series_index: number | null;
  language: string | null;
  isbn: string | null;
  publisher: string | null;
  published_date: string | null;
  description: string | null;
  /** `null` : pas encore lues dans le fichier. */
  tags_json: string | null;
  file_path: string;
  file_hash_md5: string;
  file_size: number;
  cover_path: string | null;
  format: BookFormat;
  /** Sens de lecture d'une bande dessinée ; `null` si elle ne le dit pas, et pour un EPUB. */
  reading_direction: ReadingDirection | null;
  /** Le fichier porte la fiche actuelle. Faux pour un CBZ corrigé que l'on ne sait pas modifier. */
  details_in_file: number;
  status: BookStatus;
  status_source: 'manual' | 'kosync';
  sync_enabled: number;
  /** Offert aux liseuses non reconnues depuis cette date (ms), `null` si elles ne le voient pas. */
  open_since: number | null;
  /** Dernier envoi complet à la liseuse, `null` si le livre n'a jamais été envoyé. */
  sent_at: string | null;
  /** `null` tant que le livre est visible. */
  deleted_at: string | null;
  /** Mise à la corbeille par ce compte (en mode commun, par quiconque), même si le livre reste visible. */
  trashed_at: string | null;
  added_at: string;
  updated_at: string;
  /** Note de ce compte, de 1 à 5. */
  rating: number | null;
  /** Détenu par ce compte, hors corbeille ; sinon il ne fait que le voir. */
  held: number;
  /** Partagé par ce compte avec tous les autres. */
  shared: number;
  /** Nombre de comptes choisis avec qui il le partage, sinon. */
  chosen_shares: number;
  /** Visible aussi grâce à un autre compte. */
  shared_elsewhere: number;
  can_edit: number;
  can_share: number;
  can_delete: number;
}

const FLAGS = ['details_in_file', 'sync_enabled', 'held', 'shared', 'shared_elsewhere', 'can_edit', 'can_share', 'can_delete'] as const;
type Flag = (typeof FLAGS)[number];

export interface BookRecord extends Omit<BookRow, 'authors_json' | 'tags_json' | Flag>, Record<Flag, boolean> {
  authors: Author[];
  /** `null` : pas encore lues dans le fichier. */
  tags: string[] | null;
}

/** Champs éditables d'une fiche (les colonnes liées au fichier sont gérées à part). */
export interface BookFields {
  title: string;
  sort_title: string;
  authors: Author[];
  series: string | null;
  series_index: number | null;
  language: string | null;
  isbn: string | null;
  publisher: string | null;
  published_date: string | null;
  description: string | null;
  /** `null` ou absentes : inconnues, celles de la base ne changent pas. */
  tags?: string[] | null;
}

export interface NewBook extends BookFields {
  /** À défaut, un EPUB. */
  format?: BookFormat;
  reading_direction?: ReadingDirection | null;
  file_path: string;
  file_hash_md5: string;
  /** Hash partiel KOReader ; absent, il est calculé par le rattrapage au prochain démarrage. */
  partial_md5?: string | null;
  file_size: number;
  /** Fichier reçu, avant réécriture ; un CBZ est gardé tel quel. */
  received?: ReceivedFile;
  /** Identifiant Elzevir écrit dans le fichier ; à défaut, le livre en reçoit un que son fichier ne porte pas encore. */
  uuid?: string;
  /** Identifiant Elzevir que portait le fichier reçu. */
  found_uuid?: string | null;
  /** Empreinte qu'aurait le fichier sans l'identifiant : celle des livres importés avant lui. */
  unmarked_md5?: string;
  cover?: NewCover | null;
}

/** Couverture à enregistrer : `commitFile` met le fichier en place sous le nom donné, juste avant le COMMIT. */
export interface NewCover {
  extension: CoverExtension;
  commitFile: (fileName: string) => void;
}

/** Fichiers d'un livre effacé : plus rien ne les désigne, à l'appelant de les supprimer. */
export interface BookFiles {
  file_path: string;
  cover_path: string | null;
}

export interface PurgedEntry {
  title: string;
  /** `null` si un autre compte détient encore le livre. */
  files: BookFiles | null;
}

/** Fichier d'un livre dans une nouvelle version. */
export interface FileVersion {
  hashMd5: string;
  partialMd5?: string | null;
  size: number;
}

/** Remplacement d'un EPUB en cours, ou interrompu (`epub_writes`). */
export interface EpubWrite {
  book_id: number;
  file_path: string;
  hash_md5: string;
  partial_md5: string;
  size: number;
  /** En JSON ; `null` pour un marquage. */
  fields: string | null;
}

/** Hash courant sans hash partiel, à compléter depuis le fichier. */
export interface MissingPartialHash {
  book_id: number;
  hash_md5: string;
  file_path: string;
}

/** Fichier reçu d'un CBZ corrigé, intact au début du fichier actuel. */
export interface CbzOriginal {
  size: number;
  /** Fiche à l'import, en JSON. */
  details: string;
}

/** Écriture en cours, ou interrompue, dans un CBZ : `ending` est la fin du fichier avant elle, à partir de `start`. */
export interface CbzWrite {
  start: number;
  ending: Buffer;
}

export interface InterruptedWrite extends CbzWrite {
  book_id: number;
  file_path: string;
  file_hash_md5: string;
}

/** Suite donnée à la correction d'un CBZ : `original` est noté la première fois, `in_file` dit si le fichier suit la fiche. */
export interface CbzOutcome {
  original: CbzOriginal;
  in_file: boolean;
}

/** Durée de validité des réponses d'Open Library et de Google Books. */
export const METADATA_CACHE_DAYS = 30;

export interface CachedMetadata {
  payload: string;
  /** Date SQL, en UTC. */
  fetched_at: string;
  /** Moins de `METADATA_CACHE_DAYS` jours. */
  fresh: boolean;
}

export const BOOK_SORTS = ['added', 'rating'] as const;
export type BookSort = (typeof BOOK_SORTS)[number];

/** Partage d'un livre : avec tous les comptes, ou avec ceux-ci ; liste vide, avec personne. */
export type Share = 'all' | number[];

export interface ListFilters {
  status?: BookStatus;
  series?: string;
  tag?: string;
  shelfId?: number;
  q?: string;
  /** Seulement ce que cette liseuse doit recevoir, le dernier envoyé d'abord. */
  forDevice?: DeviceView;
  share?: ShareFilter;
  device?: DeviceFilter;
  format?: BookFormat;
  /** `none` : livres sans note. */
  rating?: number | 'none';
  /** Mieux notés d'abord ; à défaut, les derniers ajoutés. */
  sort?: BookSort;
  page: number;
  perPage: number;
}

export interface TagSummary {
  tag: string;
  count: number;
}

export interface SeriesSummary {
  series: string;
  count: number;
}

export interface OpdsSeriesSummary {
  series: string;
  count: number;
  updated_at: string;
}

export interface OpdsAuthorSummary {
  file_as: string;
  count: number;
  updated_at: string;
}

export interface OpdsStats {
  total: number;
  byStatus: Record<BookStatus, number>;
  latestUpdated: string | null;
}

export interface TrashBookRecord {
  id: number;
  title: string;
  authors: Author[];
  format: BookFormat;
  deleted_at: string;
  purge_at: string;
}

export interface BookPage {
  items: BookRecord[];
  total: number;
  page: number;
  perPage: number;
}

/** Le compte détient déjà ce livre, corbeille comprise. */
export class AlreadyInLibraryError extends HttpError {
  constructor(readonly entryId: number) {
    super(409, 'book.alreadyInLibrary', { existing_book_id: entryId });
  }
}

/** Le compte a supprimé ce livre ; `trashedId` : son entrée, s'il est encore dans sa corbeille. */
export class RemovedBookError extends HttpError {
  constructor(readonly trashedId: number | null) {
    super(409, 'book.removed', { status: 'removed' });
  }
}

/** `restored` : sorti de la corbeille, à la demande de la liseuse. */
export type AddedBook = BookRecord & { restored?: true };

/** Issue d'un ajout : entrée du livre, ou raison du refus. */
type Arrival = { refused?: undefined; id: number; restored?: true } | { refused: 'present'; id: number } | { refused: 'removed'; trashedId: number | null };

function parseAuthorsJson(authorsJson: string): Author[] {
  try {
    const parsed: unknown = JSON.parse(authorsJson);
    if (Array.isArray(parsed)) return parsed as Author[];
  } catch {
    // JSON mal formé ignoré
  }
  return [];
}

export function toBookRecord(row: BookRow): BookRecord {
  const { authors_json: authorsJson, tags_json: tagsJson, ...rest } = row;
  const flags = Object.fromEntries(FLAGS.map((flag) => [flag, row[flag] === 1])) as Record<Flag, boolean>;
  return { ...rest, ...flags, authors: parseAuthorsJson(authorsJson), tags: tagsJson === null ? null : (JSON.parse(tagsJson) as string[]) };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * Accès aux livres. Les méthodes exigent `ownerId`, le compte qui demande, et ne lisent que sa bibliothèque (`LIBRARY`) :
 * le cloisonnement est appliqué ici, jamais dans l'interface. Seules la purge par rétention et le rattrapage des hashs
 * couvrent tous les comptes. `id` désigne toujours l'entrée de bibliothèque.
 */
export class BooksRepo {
  constructor(private readonly db: Db) {}

  /** Applique `LIBRARY_MODE`. Seul change ce que chacun voit ; les comptes reçoivent les entrées qui leur manquent. */
  setLibraryMode(mode: LibraryMode): void {
    this.db.prepare('UPDATE library_mode SET mode = ? WHERE mode != ?').run(mode, mode);
  }

  findById(
    ownerId: number,
    id: number,
    options: { includeDeleted?: boolean; forDevice?: DeviceView } = {},
  ): BookRecord | undefined {
    const deletedClause = options.includeDeleted ? '' : 'AND deleted_at IS NULL';
    const syncClause = options.forDevice !== undefined ? `AND ${offeredTo(options.forDevice)}` : '';
    const row = this.db
      .prepare<[number, number], BookRow>(
        `SELECT * FROM ${LIBRARY} WHERE id = ? AND user_id = ? ${deletedClause} ${syncClause}`,
      )
      .get(id, ownerId);
    return row ? toBookRecord(row) : undefined;
  }

  /** Livre visible dont ce compte peut modifier la fiche, le fichier et la couverture ; `404` ou `403` sinon. */
  requireEditable(ownerId: number, id: number): BookRecord {
    const book = this.findById(ownerId, id);
    if (!book) throw new HttpError(404, 'book.notFound');
    if (!book.can_edit) throw new HttpError(403, 'book.readOnly');
    return book;
  }

  /** Livre de cet utilisateur dont un hash (courant ou alias) correspond. */
  findByHash(ownerId: number, hashMd5: string): BookRecord | undefined {
    const row = this.db
      .prepare<[string, number], BookRow>(
        `SELECT b.* FROM ${LIBRARY} b
           JOIN document_hashes h ON h.book_id = b.book_id
          WHERE h.hash_md5 = ? AND b.user_id = ?`,
      )
      .get(hashMd5, ownerId);
    return row ? toBookRecord(row) : undefined;
  }

  list(ownerId: number, filters: ListFilters): BookPage {
    const fromClause =
      filters.shelfId !== undefined
        ? `FROM ${LIBRARY} b JOIN ${SHELVED} sb ON sb.book_id = b.book_id JOIN shelves s ON s.id = sb.shelf_id`
        : `FROM ${LIBRARY} b`;
    const conditions = ['b.user_id = ?', 'b.deleted_at IS NULL'];
    const params: Array<string | number | null> = [ownerId];
    if (filters.shelfId !== undefined) {
      conditions.push('sb.shelf_id = ?', 's.user_id = ?');
      params.push(filters.shelfId, ownerId);
    }
    if (filters.status) {
      conditions.push('b.status = ?');
      params.push(filters.status);
    }
    if (filters.series) {
      conditions.push('b.series = ?');
      params.push(filters.series);
    }
    if (filters.q) {
      const pattern = `%${escapeLike(filters.q)}%`;
      conditions.push("(b.title LIKE ? ESCAPE '\\' OR b.authors_json LIKE ? ESCAPE '\\' OR b.tags_json LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern, pattern);
    }
    if (filters.tag) {
      conditions.push('EXISTS (SELECT 1 FROM json_each(b.tags_json) t WHERE fold(t.value) = fold(?))');
      params.push(filters.tag);
    }
    if (filters.forDevice !== undefined) conditions.push(offeredTo(filters.forDevice, 'b.'));
    if (filters.share) conditions.push(SHARE_CONDITIONS[filters.share]);
    if (filters.device) conditions.push(DEVICE_CONDITIONS[filters.device]);
    if (filters.format) {
      conditions.push('b.format = ?');
      params.push(filters.format);
    }
    if (filters.rating !== undefined) {
      conditions.push('b.rating IS ?');
      params.push(filters.rating === 'none' ? null : filters.rating);
    }
    const where = conditions.join(' AND ');
    // Catalogue : la synchronisation de KOReader s'arrête au dernier livre qu'elle a pris, tout nouvel envoi doit donc le précéder.
    const bySend = filters.forDevice !== undefined ? `${queuedAt(filters.forDevice, 'b.')} DESC, ` : '';
    const byDefault = filters.shelfId !== undefined ? SHELF_ORDER : `${bySend}b.added_at DESC, b.id DESC`;
    const orderBy = filters.sort === 'rating' ? `b.rating DESC NULLS LAST, ${byDefault}` : byDefault;
    const totalRow = this.db
      .prepare<Array<string | number | null>, { total: number }>(`SELECT COUNT(*) AS total ${fromClause} WHERE ${where}`)
      .get(...params);
    const rows = this.db
      .prepare<Array<string | number | null>, BookRow>(
        `SELECT b.* ${fromClause} WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
      )
      .all(...params, filters.perPage, (filters.page - 1) * filters.perPage);
    return { items: rows.map(toBookRecord), total: totalRow?.total ?? 0, page: filters.page, perPage: filters.perPage };
  }

  /** Parmi ces livres, ceux qui sont sur une liseuse (`PRESENT`). */
  listPresent(ownerId: number, ids: number[]): Set<number> {
    const rows = this.db
      .prepare<[number, string], { id: number }>(
        `SELECT b.id FROM ${LIBRARY} b WHERE b.user_id = ? AND b.id IN (SELECT value FROM json_each(?)) AND ${PRESENT}`,
      )
      .all(ownerId, JSON.stringify(ids));
    return new Set(rows.map(({ id }) => id));
  }

  /** Séries distinctes de l'utilisateur (hors corbeille), triées par ordre alphabétique. */
  listSeries(ownerId: number): SeriesSummary[] {
    return this.db
      .prepare<[number], SeriesSummary>(
        `SELECT series, COUNT(*) AS count
           FROM ${LIBRARY}
          WHERE user_id = ? AND deleted_at IS NULL AND series IS NOT NULL AND TRIM(series) != ''
          GROUP BY series
          ORDER BY series COLLATE NOCASE ASC, series ASC`,
      )
      .all(ownerId);
  }

  /** Le compte voit au moins un livre, corbeille comprise. */
  hasAny(ownerId: number): boolean {
    const known = this.db.prepare<[number], number>(`SELECT EXISTS (SELECT 1 FROM ${LIBRARY} b WHERE b.user_id = ?)`).pluck().get(ownerId);
    return known === 1;
  }

  /** Étiquettes des livres visibles, les plus portées d'abord ; celles qui ne diffèrent que par la casse ou les accents n'en font qu'une. */
  listTags(ownerId: number): TagSummary[] {
    return this.db
      .prepare<[number], TagSummary>(
        `SELECT MIN(t.value) AS tag, COUNT(DISTINCT b.id) AS count FROM ${LIBRARY} b JOIN json_each(b.tags_json) t
          WHERE b.user_id = ? AND b.deleted_at IS NULL GROUP BY fold(t.value) ORDER BY count DESC, fold(t.value)`,
      )
      .all(ownerId);
  }

  /** Empreinte O(1) qui change à toute écriture en base (locale ou externe), pour invalider un cache mémoire. */
  mutationStamp(): string {
    const dataVersion = this.db.pragma('data_version', { simple: true }) as number;
    const row = this.db.prepare<[], { changes: number }>('SELECT total_changes() AS changes').get();
    return `${dataVersion}:${row?.changes ?? 0}`;
  }

  /** Compteurs OPDS de l'utilisateur (hors corbeille) pour la racine du catalogue. */
  opdsStats(ownerId: number, options: { forDevice?: DeviceView } = {}): OpdsStats {
    const syncClause = options.forDevice !== undefined ? `AND ${offeredTo(options.forDevice)}` : '';
    const byStatus: Record<BookStatus, number> = { to_read: 0, reading: 0, read: 0, archived: 0 };
    const rows = this.db
      .prepare<[number], { status: BookStatus; count: number; max_updated: string }>(
        `SELECT status, COUNT(*) AS count, MAX(updated_at) AS max_updated
           FROM ${LIBRARY}
          WHERE user_id = ? AND deleted_at IS NULL ${syncClause}
          GROUP BY status`,
      )
      .all(ownerId);
    let total = 0;
    let latestUpdated: string | null = null;
    for (const row of rows) {
      byStatus[row.status] = row.count;
      total += row.count;
      if (latestUpdated === null || row.max_updated > latestUpdated) latestUpdated = row.max_updated;
    }
    return { total, byStatus, latestUpdated };
  }

  /** Séries distinctes de l'utilisateur (hors corbeille) avec date de dernière mise à jour, pour OPDS. */
  listOpdsSeries(ownerId: number, options: { forDevice?: DeviceView } = {}): OpdsSeriesSummary[] {
    const syncClause = options.forDevice !== undefined ? `AND ${offeredTo(options.forDevice)}` : '';
    return this.db
      .prepare<[number], OpdsSeriesSummary>(
        `SELECT series, COUNT(*) AS count, MAX(updated_at) AS updated_at
           FROM ${LIBRARY}
          WHERE user_id = ? AND deleted_at IS NULL ${syncClause} AND series IS NOT NULL AND TRIM(series) != ''
          GROUP BY series
          ORDER BY series COLLATE NOCASE ASC, series ASC`,
      )
      .all(ownerId);
  }

  /** Livres d'une série de l'utilisateur (hors corbeille), triés par `series_index` puis titre. */
  listBySeries(
    ownerId: number,
    series: string,
    page: number,
    perPage: number,
    options: { forDevice?: DeviceView } = {},
  ): BookPage {
    const syncClause = options.forDevice !== undefined ? `AND ${offeredTo(options.forDevice)}` : '';
    const totalRow = this.db
      .prepare<[number, string], { total: number }>(
        `SELECT COUNT(*) AS total FROM ${LIBRARY} WHERE user_id = ? AND deleted_at IS NULL ${syncClause} AND series = ?`,
      )
      .get(ownerId, series);
    const rows = this.db
      .prepare<[number, string, number, number], BookRow>(
        `SELECT * FROM ${LIBRARY}
          WHERE user_id = ? AND deleted_at IS NULL ${syncClause} AND series = ?
          ORDER BY (series_index IS NULL) ASC, series_index ASC, sort_title COLLATE NOCASE ASC, title COLLATE NOCASE ASC, id ASC
          LIMIT ? OFFSET ?`,
      )
      .all(ownerId, series, perPage, (page - 1) * perPage);
    return { items: rows.map(toBookRecord), total: totalRow?.total ?? 0, page, perPage };
  }

  /** Auteurs distincts (`file_as`) de l'utilisateur (hors corbeille), triés de façon déterministe. */
  listOpdsAuthors(ownerId: number, options: { forDevice?: DeviceView } = {}): OpdsAuthorSummary[] {
    const syncClause = options.forDevice !== undefined ? `AND ${offeredTo(options.forDevice)}` : '';
    const rows = this.db
      .prepare<[number], { id: number; authors_json: string; updated_at: string }>(
        `SELECT id, authors_json, updated_at FROM ${LIBRARY} WHERE user_id = ? AND deleted_at IS NULL ${syncClause}`,
      )
      .all(ownerId);
    const map = new Map<string, { bookIds: Set<number>; updated_at: string }>();
    for (const row of rows) {
      for (const author of parseAuthorsJson(row.authors_json)) {
        const key = (author.file_as?.trim() || author.name?.trim() || '').trim();
        if (!key) continue;
        const current = map.get(key);
        if (!current) {
          map.set(key, { bookIds: new Set([row.id]), updated_at: row.updated_at });
        } else {
          current.bookIds.add(row.id);
          if (row.updated_at > current.updated_at) current.updated_at = row.updated_at;
        }
      }
    }
    const result: OpdsAuthorSummary[] = [];
    for (const [file_as, data] of map) {
      result.push({ file_as, count: data.bookIds.size, updated_at: data.updated_at });
    }
    result.sort(
      (a, b) =>
        a.file_as.localeCompare(b.file_as, 'fr', { sensitivity: 'base' }) ||
        (a.file_as < b.file_as ? -1 : a.file_as > b.file_as ? 1 : 0),
    );
    return result;
  }

  /** Livres d'un auteur (`file_as`) de l'utilisateur (hors corbeille), triés par `sort_title`. */
  listByAuthor(
    ownerId: number,
    authorFileAs: string,
    page: number,
    perPage: number,
    options: { forDevice?: DeviceView } = {},
  ): BookPage {
    const syncClause = options.forDevice !== undefined ? `AND ${offeredTo(options.forDevice, 'b.')}` : '';
    const baseWhere = `FROM ${LIBRARY} b
      WHERE b.user_id = ?
        AND b.deleted_at IS NULL
        ${syncClause}
        AND json_valid(b.authors_json)
        AND EXISTS (
          SELECT 1 FROM json_each(b.authors_json) je
           WHERE COALESCE(NULLIF(TRIM(json_extract(je.value, '$.file_as')), ''), TRIM(json_extract(je.value, '$.name'))) = ?
        )`;
    const totalRow = this.db
      .prepare<[number, string], { total: number }>(`SELECT COUNT(*) AS total ${baseWhere}`)
      .get(ownerId, authorFileAs);
    const rows = this.db
      .prepare<[number, string, number, number], BookRow>(
        `SELECT b.* ${baseWhere}
          ORDER BY b.sort_title COLLATE NOCASE ASC, b.title COLLATE NOCASE ASC, b.id ASC
          LIMIT ? OFFSET ?`,
      )
      .all(ownerId, authorFileAs, perPage, (page - 1) * perPage);
    return { items: rows.map(toBookRecord), total: totalRow?.total ?? 0, page, perPage };
  }

  /** Recherche OPDS sur titre, auteurs et série (hors corbeille), triée par `sort_title`. */
  searchOpds(
    ownerId: number,
    query: string,
    page: number,
    perPage: number,
    options: { forDevice?: DeviceView } = {},
  ): BookPage {
    const syncClause = options.forDevice !== undefined ? `AND ${offeredTo(options.forDevice)}` : '';
    const pattern = `%${escapeLike(query)}%`;
    const where = `user_id = ? AND deleted_at IS NULL ${syncClause} AND (
      title LIKE ? ESCAPE '\\'
      OR authors_json LIKE ? ESCAPE '\\'
      OR COALESCE(series, '') LIKE ? ESCAPE '\\'
    )`;
    const totalRow = this.db
      .prepare<[number, string, string, string], { total: number }>(`SELECT COUNT(*) AS total FROM ${LIBRARY} WHERE ${where}`)
      .get(ownerId, pattern, pattern, pattern);
    const rows = this.db
      .prepare<[number, string, string, string, number, number], BookRow>(
        `SELECT * FROM ${LIBRARY}
          WHERE ${where}
          ORDER BY sort_title COLLATE NOCASE ASC, title COLLATE NOCASE ASC, id ASC
          LIMIT ? OFFSET ?`,
      )
      .all(ownerId, pattern, pattern, pattern, perPage, (page - 1) * perPage);
    return { items: rows.map(toBookRecord), total: totalRow?.total ?? 0, page, perPage };
  }

  /** Corbeille de l'utilisateur, avec date de purge prévue. */
  listTrash(ownerId: number, retentionDays: number): TrashBookRecord[] {
    const rows = this.db
      .prepare<[string, number], { id: number; title: string; authors_json: string; format: BookFormat; deleted_at: string; purge_at: string }>(
        `SELECT id, title, authors_json, format, trashed_at AS deleted_at, datetime(trashed_at, ?) AS purge_at
           FROM ${LIBRARY}
          WHERE user_id = ? AND trashed_at IS NOT NULL
          ORDER BY trashed_at DESC, id DESC`,
      )
      .all(`+${retentionDays} days`, ownerId);
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      authors: parseAuthorsJson(row.authors_json),
      format: row.format,
      deleted_at: row.deleted_at,
      purge_at: row.purge_at,
    }));
  }

  isInTrash(ownerId: number, id: number): boolean {
    return this.findTrashed(id)?.user_id === ownerId;
  }

  /** Entrées (tous comptes) en corbeille depuis plus longtemps que le délai de rétention. */
  listExpiredTrashIds(retentionDays: number): number[] {
    const rows = this.db
      .prepare<[string], { id: number }>(`SELECT id FROM ${LIBRARY} WHERE trashed_at < datetime('now', ?)`)
      .all(`-${retentionDays} days`);
    return rows.map((row) => row.id);
  }

  /**
   * Vide la corbeille d'un livre : le compte ne le détient plus, ou plus personne en mode commun. Le livre est effacé pour
   * tous (hashs, étagères, progression du lecteur web et cache compris) quand il n'a plus de détenteur. Sinon, ce compte
   * garde son entrée si un autre lui partage le livre ; elle part avec ses étagères et sa position dans le cas contraire.
   * Sans `ownerId`, l'entrée peut être celle de n'importe quel compte : réservé à la purge par rétention.
   */
  purgeEntry(id: number, ownerId?: number): PurgedEntry | undefined {
    const run = this.db.transaction((): PurgedEntry | undefined => {
      const entry = this.findTrashed(id);
      if (!entry || (ownerId !== undefined && entry.user_id !== ownerId)) return undefined;
      const { user_id: userId, book_id: bookId, title } = entry;
      rememberRights(this.db, userId, bookId);
      this.db
        .prepare(`UPDATE library_entries SET held_at = NULL, shared = 0, deleted_at = NULL WHERE book_id = ? AND ${CONCERNED}`)
        .run(bookId, userId);
      const [files] = this.db
        .prepare<[number], BookFiles>(
          `DELETE FROM books
            WHERE id = ? AND NOT EXISTS (SELECT 1 FROM library_entries e WHERE e.book_id = books.id AND e.held_at IS NOT NULL)
           RETURNING file_path, cover_path`,
        )
        .all(bookId);
      if (!files && !this.findById(userId, id)) {
        this.db.prepare('DELETE FROM library_entries WHERE id = ?').run(id);
        this.db
          .prepare('DELETE FROM shelf_books WHERE book_id = ? AND shelf_id IN (SELECT id FROM shelves WHERE user_id = ?)')
          .run(bookId, userId);
        this.db.prepare('DELETE FROM web_progress WHERE book_id = ? AND user_id = ?').run(bookId, userId);
        this.db.prepare('DELETE FROM site_highlights WHERE book_id = ? AND user_id = ?').run(bookId, userId);
      }
      return { title, files: files ?? null };
    });
    return run.immediate();
  }

  private findTrashed(id: number): Pick<BookRow, 'user_id' | 'book_id' | 'title' | 'trashed_at'> | undefined {
    return this.db
      .prepare<[number], Pick<BookRow, 'user_id' | 'book_id' | 'title' | 'trashed_at'>>(
        `SELECT user_id, book_id, title, trashed_at FROM ${LIBRARY} WHERE id = ? AND trashed_at IS NOT NULL`,
      )
      .get(id);
  }

  /**
   * Le compte devient détenteur du livre déjà connu du serveur sous l'empreinte du fichier reçu (fichier d'origine, hash
   * courant ou ancien), qu'il le voie déjà ou non. `undefined` si aucun ne correspond ; `409` s'il le détient déjà,
   * corbeille comprise. Depuis la liseuse, un livre que ce compte a supprimé est refusé (`409`, `status: removed`), sauf avec
   * `force` s'il peut le faire revenir : sorti de la corbeille, ou ajouté de nouveau.
   */
  addKnown(ownerId: number, received: ReceivedFile, fromDevice = false, force = false): AddedBook | undefined {
    const run = this.db.transaction(() => this.join(ownerId, received, [received.hashMd5], fromDevice, force));
    const arrival = run.immediate();
    return arrival && this.settle(ownerId, arrival);
  }

  /** Livre arrivé, ou refus : levé hors transaction, pour garder ce que l'envoi a appris. */
  private settle(ownerId: number, arrival: Arrival): AddedBook {
    if (arrival.refused === 'removed') throw new RemovedBookError(arrival.trashedId);
    if (arrival.refused === 'present') throw new AlreadyInLibraryError(arrival.id);
    const book = this.requireBook(ownerId, arrival.id);
    return arrival.restored ? { ...book, restored: true } : book;
  }

  /** `hashes` : empreintes complètes du contenu reçu, avant et (si elle est connue) après réécriture. */
  private join(
    ownerId: number,
    received: ReceivedFile | null,
    hashes: string[],
    fromDevice: boolean,
    force: boolean,
  ): Arrival | undefined {
    const list = JSON.stringify(hashes);
    // Fichier d'un doublon fusionné : le livre gardé est celui du compte, l'envoyer de nouveau ne défait pas la fusion.
    const merged = this.db
      .prepare<[number, string], { id: number }>(
        `SELECT b.id FROM uploaded_files f JOIN ${LIBRARY} b ON b.book_id = f.book_id AND b.user_id = f.user_id AND b.deleted_at IS NULL
          WHERE f.user_id = ? AND f.edition IS NOT NULL AND f.hash_md5 IN (SELECT value FROM json_each(?)) LIMIT 1`,
      )
      .get(ownerId, list);
    if (merged) return { refused: 'present', id: merged.id };
    // `entry_id` : livre vu ou à la corbeille. Un détenteur peut ne plus le voir (mode commun, supprimé par un autre).
    const [book] = this.db
      .prepare<
        [number, number, string, string],
        { id: number; file_hash_md5: string; entry_id: number | null; holder: number; visible: number; common: number }
      >(
        `SELECT b.id, b.file_hash_md5, v.id AS entry_id, v.id IS NOT NULL AND e.held_at IS NOT NULL AS holder,
                v.id IS NOT NULL AND v.deleted_at IS NULL AS visible, (SELECT mode FROM library_mode) = 'shared' AS common
           FROM books b
           LEFT JOIN library_entries e ON e.book_id = b.id AND e.user_id = ?
           LEFT JOIN ${LIBRARY} v ON v.id = e.id AND v.user_id = ?
          WHERE b.original_md5 IN (SELECT value FROM json_each(?))
             OR b.id IN (SELECT book_id FROM document_hashes WHERE hash_md5 IN (SELECT value FROM json_each(?)))
          ORDER BY holder DESC, (v.id IS NULL) ASC, b.id ASC
          LIMIT 1`,
      )
      .all(ownerId, ownerId, list, list);
    if (book && received) this.markUploaded(ownerId, book.id, received);

    const visible = book?.visible === 1;
    const removal = fromDevice ? findRemoval(this.db, ownerId, hashes) : undefined;
    // En mode commun, un livre connu que l'on ne voit pas a été supprimé pour tous.
    const trashed = book?.visible === 0 && (book.holder === 1 || (fromDevice && book.common === 1));
    if (force && fromDevice && trashed && book.entry_id !== null && this.restore(ownerId, book.entry_id)) {
      return { id: book.entry_id, restored: true };
    }
    const kept = trashed || (removal !== undefined && !visible && !(force && removal.mayReturn));
    if (received && kept) {
      // Le livre d'un autre compte ne doit pas être lié à cette suppression : seules les empreintes le sont.
      rememberFile(this.db, ownerId, trashed ? book.id : null, hashes, received);
    }
    if (fromDevice && kept) return { refused: 'removed', trashedId: trashed && book.holder === 1 ? book.entry_id : null };
    if (!book) return undefined;
    // Supprimé et visible : ce compte l'a supprimé, un autre le lui partage. Il ne le détient pas de nouveau.
    if (book.entry_id !== null && (book.holder === 1 || (removal && visible))) return { refused: 'present', id: book.entry_id };
    const id = this.hold(ownerId, book.id, book.file_hash_md5);
    liftRemovals(this.db, ownerId, book.id, [...hashes, book.file_hash_md5]);
    return { id };
  }

  /**
   * Le compte a envoyé ce fichier : la copie restée sur sa liseuse sera reconnue. Celui d'un doublon fusionné reste au livre gardé
   * tant que l'autre n'est pas revenu.
   */
  private markUploaded(ownerId: number, bookId: number, file: ReceivedFile): void {
    this.db
      .prepare(
        `INSERT INTO uploaded_files (user_id, hash_md5, partial_md5, book_id) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, hash_md5) DO UPDATE
           SET partial_md5 = excluded.partial_md5, book_id = excluded.book_id, edition = NULL, same_text = 1
         WHERE edition IS NULL OR edition != (SELECT uuid FROM books WHERE id = excluded.book_id)`,
      )
      .run(ownerId, file.hashMd5, file.partialMd5, bookId);
  }

  /**
   * Crée le livre et son entrée dans une seule transaction. Si le contenu est déjà connu (autre compte, ou envoi
   * simultané du même fichier), rien n'est créé : le livre existant rejoint la bibliothèque, ou est refusé, comme avec
   * `addKnown`, et le `file_path` retourné n'est pas celui de `book`.
   */
  createWithHash(ownerId: number, book: NewBook, fromDevice = false, force = false): AddedBook {
    const run = this.db.transaction((): Arrival => {
      const received = book.received ?? null;
      const hashes = [...(received ? [received.hashMd5] : []), ...(book.unmarked_md5 ? [book.unmarked_md5] : []), book.file_hash_md5];
      const known = this.join(ownerId, received, hashes, fromDevice, force);
      if (known) {
        // Livre importé avant que l'empreinte d'origine soit gardée : on l'apprend maintenant.
        if (!known.refused && received) {
          this.db
            .prepare(
              `UPDATE books SET original_md5 = ?
                WHERE id = (SELECT book_id FROM library_entries WHERE id = ?) AND original_md5 IS NULL`,
            )
            .run(received.hashMd5, known.id);
        }
        return known;
      }
      const result = this.db
        .prepare(
          `INSERT INTO books (title, sort_title, authors_json, series, series_index, language, isbn, publisher,
                              published_date, description, file_path, file_hash_md5, file_size, original_md5, format,
                              reading_direction, uuid, uuid_in_file, found_uuid, tags_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          book.title,
          book.sort_title,
          JSON.stringify(book.authors),
          book.series,
          book.series_index,
          book.language,
          book.isbn,
          book.publisher,
          book.published_date,
          book.description,
          book.file_path,
          book.file_hash_md5,
          book.file_size,
          received?.hashMd5 ?? null,
          book.format ?? 'epub',
          book.reading_direction ?? null,
          book.uuid ?? randomUUID(),
          book.uuid ? 1 : 0,
          book.found_uuid ?? null,
          book.tags ? JSON.stringify(book.tags) : null,
        );
      const bookId = Number(result.lastInsertRowid);
      this.insertCurrentHash(bookId, book.file_hash_md5, book.partial_md5);
      if (received) this.markUploaded(ownerId, bookId, received);
      const id = this.hold(ownerId, bookId, null);
      liftRemovals(this.db, ownerId, bookId, hashes);
      if (book.cover) {
        const coverPath = `${bookId}.${book.cover.extension}`;
        this.setCover(ownerId, id, coverPath);
        book.cover.commitFile(coverPath);
      }
      return { id };
    });
    return this.settle(ownerId, run.immediate());
  }

  /**
   * Édition avec nouveau fichier : met à jour la fiche, passe l'ancien hash en alias (`is_current = 0`) et enregistre
   * le nouveau, dans une seule transaction. Si le contenu redevient celui d'une ancienne version du même livre, son hash
   * redevient courant ; celui d'un autre livre est refusé (`409`). `commitFile` (renommage du fichier) est exécuté en dernier, avant le COMMIT :
   * s'il échoue, tout est annulé.
   */
  updateWithNewHash(
    ownerId: number,
    id: number,
    fields: BookFields,
    file: FileVersion,
    commitFile: () => void,
    { cbz, marked = false }: { cbz?: CbzOutcome; marked?: boolean } = {},
  ): BookRecord {
    const run = this.db.transaction((): void => {
      this.replaceFile(this.requireEditable(ownerId, id).book_id, file, { fields, marked, ...(cbz ? { cbz } : {}) });
      commitFile();
    });
    run();
    return this.requireBook(ownerId, id);
  }

  /** Marquage : le fichier porte désormais l'identifiant du livre, sa fiche ne change pas. `404` si le livre n'existe plus. */
  markFile(bookId: number, file: FileVersion, commitFile: () => void, cbz?: CbzOutcome): void {
    const run = this.db.transaction((): void => {
      if (!this.db.prepare('SELECT 1 FROM books WHERE id = ?').get(bookId)) throw new HttpError(404, 'book.notFound');
      this.replaceFile(bookId, file, { fields: null, marked: true, ...(cbz ? { cbz } : {}) });
      commitFile();
    });
    run();
  }

  /**
   * Enregistre une nouvelle version du fichier, dans une transaction. `fields` : fiche corrigée ; `null` si seul l'identifiant a
   * été ajouté. `marked` : le fichier porte l'identifiant.
   */
  private replaceFile(bookId: number, file: FileVersion, { fields, marked, cbz }: { fields: BookFields | null; marked: boolean; cbz?: CbzOutcome }): void {
    const clash = this.db.prepare<[string], { book_id: number }>('SELECT book_id FROM document_hashes WHERE hash_md5 = ?').get(file.hashMd5);
    if (clash && clash.book_id !== bookId) throw new HttpError(409, 'book.hashConflict');
    if (clash) this.forgetHash(bookId, file.hashMd5);
    if (fields) this.writeFields(bookId, fields);
    this.db
      .prepare('UPDATE books SET file_hash_md5 = ?, file_size = ?, uuid_in_file = ? WHERE id = ?')
      .run(file.hashMd5, file.size, marked ? 1 : 0, bookId);
    // Après une correction, toutes les versions précédentes sont périmées ; après un marquage, aucune ne l'est de plus.
    this.db
      .prepare('UPDATE document_hashes SET only_marked_since = ? AND (is_current OR only_marked_since), is_current = 0 WHERE book_id = ?')
      .run(fields ? 0 : 1, bookId);
    this.insertCurrentHash(bookId, file.hashMd5, file.partialMd5);
    if (cbz) this.writeCbzOutcome(bookId, cbz);
  }

  /**
   * Retire un ancien hash qui va être réinséré comme courant : `KNOWN_HASH` suit l'ordre des insertions, il doit donc
   * redevenir le dernier. Un compte arrivé avec ce hash connaît toujours les suivants : son repère passe au premier d'entre eux.
   */
  private forgetHash(bookId: number, hashMd5: string): void {
    this.db
      .prepare(
        `UPDATE library_entries
            SET since_md5 = COALESCE(
                  (SELECT n.hash_md5 FROM document_hashes n
                    WHERE n.book_id = library_entries.book_id
                      AND n.rowid > (SELECT s.rowid FROM document_hashes s WHERE s.hash_md5 = library_entries.since_md5)
                    ORDER BY n.rowid LIMIT 1),
                  since_md5)
          WHERE book_id = ? AND since_md5 = ?`,
      )
      .run(bookId, hashMd5);
    this.db.prepare('DELETE FROM document_hashes WHERE book_id = ? AND hash_md5 = ?').run(bookId, hashMd5);
  }

  /**
   * Hash déjà pris par un autre livre que `bookId`, sous une version que ce compte ne connaît pas : un refus lui en
   * révélerait l'existence. Une ancienne version de `bookId` lui-même n'est jamais refusée, donc jamais révélée.
   */
  isHashHidden(ownerId: number, bookId: number, hashMd5: string): boolean {
    const row = this.db
      .prepare<[number, string, number], { known: number }>(
        `SELECT EXISTS (SELECT 1 FROM ${LIBRARY} b WHERE b.book_id = h.book_id AND b.user_id = ? AND ${KNOWN_HASH}) AS known
           FROM document_hashes h WHERE h.hash_md5 = ? AND h.book_id != ?`,
      )
      .get(ownerId, hashMd5, bookId);
    return row?.known === 0;
  }

  /** Livre commun dont ce compte peut modifier la fiche, le fichier et la couverture. */
  private editableBookId(ownerId: number, id: number): number | undefined {
    const book = this.findById(ownerId, id);
    return book?.can_edit ? book.book_id : undefined;
  }

  private requireBook(ownerId: number, id: number): BookRecord {
    const book = this.findById(ownerId, id);
    if (!book) throw new Error('Livre introuvable après écriture.');
    return book;
  }

  /**
   * Le compte détient désormais le livre ; retourne l'identifiant de son entrée. S'il en avait déjà une, son état est
   * gardé ; la date et l'empreinte d'arrivée repartent de maintenant si le livre ne lui était plus visible.
   */
  private hold(ownerId: number, bookId: number, sinceMd5: string | null): number {
    const visible = this.db
      .prepare<[number, number], { id: number }>(
        `SELECT id FROM ${LIBRARY} WHERE book_id = ? AND user_id = ? AND deleted_at IS NULL`,
      )
      .get(bookId, ownerId);
    if (visible) {
      this.db.prepare(`UPDATE library_entries SET held_at = ${NOW_MS}, deleted_at = NULL WHERE id = ?`).run(visible.id);
      return visible.id;
    }
    const row = this.db
      .prepare<[number, number, string | null], { id: number }>(
        `INSERT INTO library_entries (user_id, book_id, since_md5, held_at) VALUES (?, ?, ?, ${NOW_MS})
         ON CONFLICT (user_id, book_id) DO UPDATE
           SET held_at = excluded.held_at, shared = 0, deleted_at = NULL, since_md5 = excluded.since_md5,
               added_at = datetime('now'), updated_at = datetime('now')
         RETURNING id`,
      )
      .get(ownerId, bookId, sinceMd5);
    if (!row) throw new Error('Entrée de bibliothèque introuvable après écriture.');
    // Un livre qui revient n'est plus partagé.
    this.db.prepare('DELETE FROM entry_shares WHERE entry_id = ?').run(row.id);
    return row.id;
  }

  private insertCurrentHash(bookId: number, hashMd5: string, partialMd5: string | null | undefined): void {
    this.db
      .prepare('INSERT INTO document_hashes (book_id, hash_md5, partial_md5, is_current) VALUES (?, ?, ?, 1)')
      .run(bookId, hashMd5, partialMd5 ?? null);
  }

  /** Livres (tous comptes, corbeille comprise) dont le hash courant n'a pas de hash partiel — rattrapage au démarrage. */
  listMissingPartialHashes(): MissingPartialHash[] {
    return this.db
      .prepare<[], MissingPartialHash>(
        `SELECT h.book_id, h.hash_md5, b.file_path FROM document_hashes h
           JOIN books b ON b.id = h.book_id
          WHERE h.is_current = 1 AND h.partial_md5 IS NULL
          ORDER BY h.book_id ASC`,
      )
      .all();
  }

  setPartialHash(bookId: number, hashMd5: string, partialMd5: string): void {
    this.db.prepare('UPDATE document_hashes SET partial_md5 = ? WHERE book_id = ? AND hash_md5 = ?').run(partialMd5, bookId, hashMd5);
  }

  /** Édition sans changement d'octets du fichier : seules les colonnes de la fiche sont mises à jour. */
  updateFields(ownerId: number, id: number, fields: BookFields, cbz?: CbzOutcome): BookRecord {
    const run = this.db.transaction((): void => {
      const { book_id: bookId } = this.requireEditable(ownerId, id);
      this.writeFields(bookId, fields);
      if (cbz) this.writeCbzOutcome(bookId, cbz);
    });
    run();
    return this.requireBook(ownerId, id);
  }

  private writeCbzOutcome(bookId: number, { original, in_file }: CbzOutcome): void {
    this.db.prepare('INSERT OR IGNORE INTO cbz_originals (book_id, size, details) VALUES (?, ?, ?)').run(bookId, original.size, original.details);
    this.db.prepare('UPDATE books SET details_in_file = ? WHERE id = ?').run(in_file ? 1 : 0, bookId);
  }

  /** Empreinte du fichier reçu. */
  findOriginalMd5(bookId: number): string | null {
    return this.db.prepare<[number], { original_md5: string | null }>('SELECT original_md5 FROM books WHERE id = ?').get(bookId)?.original_md5 ?? null;
  }

  /** Fichier reçu d'un CBZ ; `undefined` s'il n'a jamais été corrigé : son fichier est alors celui qui a été reçu. */
  findCbzOriginal(bookId: number): CbzOriginal | undefined {
    return this.db.prepare<[number], CbzOriginal>('SELECT size, details FROM cbz_originals WHERE book_id = ?').get(bookId);
  }

  findCbzWrite(bookId: number): CbzWrite | undefined {
    return this.db.prepare<[number], CbzWrite>('SELECT start, ending FROM cbz_writes WHERE book_id = ?').get(bookId);
  }

  listCbzWrites(): InterruptedWrite[] {
    return this.db
      .prepare<[], InterruptedWrite>(
        'SELECT w.book_id, w.start, w.ending, b.file_path, b.file_hash_md5 FROM cbz_writes w JOIN books b ON b.id = w.book_id ORDER BY w.book_id',
      )
      .all();
  }

  /**
   * À appeler avant de toucher au fichier : garde de quoi annuler l'écriture. Au retour, la ligne est sur le disque, même en
   * cas de coupure de courant. `404` si le livre n'existe plus.
   */
  beginCbzWrite(bookId: number, { start, ending }: CbzWrite): void {
    this.durably(() => {
      const { changes } = this.db
        .prepare('INSERT INTO cbz_writes (book_id, start, ending) SELECT id, ?, ? FROM books WHERE id = ?')
        .run(start, ending, bookId);
      if (changes === 0) throw new HttpError(404, 'book.notFound');
    });
  }

  /** Écriture terminée (dans la transaction qui enregistre la nouvelle empreinte) ou annulée. */
  endCbzWrite(bookId: number): void {
    this.db.prepare('DELETE FROM cbz_writes WHERE book_id = ?').run(bookId);
  }

  /** Identifiant Elzevir du livre. */
  uuidOf(bookId: number): string {
    const row = this.db.prepare<[number], { uuid: string }>('SELECT uuid FROM books WHERE id = ?').get(bookId);
    if (!row) throw new HttpError(404, 'book.notFound');
    return row.uuid;
  }

  /**
   * Livre visible de ce compte dont ce fichier portait l'identifiant à l'import : sans doute le même. Rien n'est dit d'un livre
   * que le compte ne voit pas.
   */
  findProbableDuplicate(ownerId: number, id: number): { id: number; title: string } | null {
    return (
      this.db
        .prepare<[number, number, number], { id: number; title: string }>(
          `SELECT o.id, o.title FROM ${LIBRARY} b JOIN books f ON f.id = b.book_id JOIN books k ON k.uuid = f.found_uuid AND k.id != f.id
             JOIN ${LIBRARY} o ON o.book_id = k.id AND o.user_id = ? AND o.deleted_at IS NULL
            WHERE b.id = ? AND b.user_id = ?`,
        )
        .get(ownerId, id, ownerId) ?? null
    );
  }

  /** À appeler avant de remplacer un EPUB : note ce qui va arriver. Au retour, la ligne est sur le disque. `404` si le livre n'existe plus. */
  beginEpubWrite(bookId: number, { hashMd5, partialMd5, size }: FileVersion, fields: BookFields | null): void {
    this.durably(() => {
      const { changes } = this.db
        .prepare('INSERT OR REPLACE INTO epub_writes (book_id, hash_md5, partial_md5, size, fields) SELECT id, ?, ?, ?, ? FROM books WHERE id = ?')
        .run(hashMd5, partialMd5, size, fields && JSON.stringify(fields), bookId);
      if (changes === 0) throw new HttpError(404, 'book.notFound');
    });
  }

  /** Remplacement terminé, dans la transaction qui l'enregistre, ou annulé. */
  endEpubWrite(bookId: number): void {
    this.db.prepare('DELETE FROM epub_writes WHERE book_id = ?').run(bookId);
  }

  listEpubWrites(bookId: number | null = null): EpubWrite[] {
    return this.db
      .prepare<{ bookId: number | null }, EpubWrite>(
        'SELECT w.*, b.file_path FROM epub_writes w JOIN books b ON b.id = w.book_id WHERE @bookId IS NULL OR w.book_id = @bookId ORDER BY w.book_id',
      )
      .all({ bookId });
  }

  /** Le nouveau fichier d'un remplacement interrompu est en place : la base le rejoint. */
  finishEpubWrite({ book_id: bookId, hash_md5: hashMd5, partial_md5: partialMd5, size, fields }: EpubWrite): void {
    const run = this.db.transaction((): void => {
      this.replaceFile(bookId, { hashMd5, partialMd5, size }, { fields: fields === null ? null : (JSON.parse(fields) as BookFields), marked: true });
      this.endEpubWrite(bookId);
    });
    run();
  }

  /** Au retour, ce que `write` a écrit résiste à une coupure de courant ; en mode WAL, SQLite ne le garantit que si on le lui demande. */
  private durably(write: () => void): void {
    const previous = this.db.pragma('synchronous', { simple: true }) as number;
    this.db.pragma('synchronous = FULL');
    try {
      write();
    } finally {
      this.db.pragma(`synchronous = ${previous}`);
    }
  }

  /** Livres dont les étiquettes n'ont jamais été lues, corbeille comprise. */
  listUntagged(): number[] {
    return this.db.prepare<[], number>('SELECT id FROM books WHERE tags_json IS NULL ORDER BY id').pluck().all();
  }

  findUntagged(bookId: number): { file_path: string; format: BookFormat } | undefined {
    return this.db.prepare<[number], { file_path: string; format: BookFormat }>('SELECT file_path, format FROM books WHERE id = ? AND tags_json IS NULL').get(bookId);
  }

  /** Étiquettes lues dans un fichier qu'Elzevir n'a jamais étiqueté : ce sont aussi celles du CBZ reçu. */
  saveReadTags(bookId: number, tags: string[]): void {
    const run = this.db.transaction((): void => {
      const json = JSON.stringify(tags);
      const { changes } = this.db.prepare('UPDATE books SET tags_json = ? WHERE id = ? AND tags_json IS NULL').run(json, bookId);
      if (changes > 0) this.db.prepare("UPDATE cbz_originals SET details = json_set(details, '$.tags', json(?)) WHERE book_id = ?").run(json, bookId);
    });
    run();
  }

  private writeFields(bookId: number, fields: BookFields): void {
    this.db
      .prepare(
        `UPDATE books SET title = ?, sort_title = ?, authors_json = ?, series = ?, series_index = ?, language = ?, isbn = ?,
                          publisher = ?, published_date = ?, description = ?, tags_json = COALESCE(?, tags_json), updated_at = datetime('now')
          WHERE id = ?`,
      )
      .run(
        fields.title,
        fields.sort_title,
        JSON.stringify(fields.authors),
        fields.series,
        fields.series_index,
        fields.language,
        fields.isbn,
        fields.publisher,
        fields.published_date,
        fields.description,
        fields.tags ? JSON.stringify(fields.tags) : null,
        bookId,
      );
    // Une proposition de la liseuse qui dit désormais la même chose que la fiche n'a plus d'objet.
    const settle = this.db.prepare('UPDATE metadata_proposals SET pending = 0 WHERE book_id = ? AND field = ? AND value = ?');
    for (const [field, value] of Object.entries(currentValues(fields))) settle.run(bookId, field, value);
  }

  setCover(ownerId: number, id: number, coverPath: string | null): void {
    this.db.prepare('UPDATE books SET cover_path = ? WHERE id = ?').run(coverPath, this.editableBookId(ownerId, id) ?? null);
  }

  /** Pose une couverture sur un livre qui n'en a pas ; `false` s'il en a déjà une ou n'existe plus. */
  addMissingCover(ownerId: number, id: number, cover: NewCover): boolean {
    const run = this.db.transaction((): boolean => {
      const bookId = this.editableBookId(ownerId, id);
      if (bookId === undefined) return false;
      const coverPath = `${bookId}.${cover.extension}`;
      const { changes } = this.db
        .prepare("UPDATE books SET cover_path = ?, updated_at = datetime('now') WHERE id = ? AND cover_path IS NULL")
        .run(coverPath, bookId);
      if (changes === 0) return false;
      cover.commitFile(coverPath);
      return true;
    });
    return run();
  }

  /**
   * Dernière réponse gardée d'une source de métadonnées, avec son âge. Une réponse antérieure à l'ajout d'un livre déjà
   * connu du serveur est ignorée : elle vient d'un autre compte.
   */
  findMetadataSource(ownerId: number, id: number, source: string): CachedMetadata | undefined {
    const row = this.db
      .prepare<[string, number, string, number], { payload: string; fetched_at: string; fresh: number }>(
        `SELECT m.payload, m.fetched_at, m.fetched_at > datetime('now', ?) AS fresh
           FROM metadata_sources m JOIN ${LIBRARY} b ON b.book_id = m.book_id
          WHERE b.id = ? AND m.source = ? AND b.user_id = ? AND (b.since_md5 IS NULL OR m.fetched_at > b.added_at)`,
      )
      .get(`-${METADATA_CACHE_DAYS} days`, id, source, ownerId);
    return row && { ...row, fresh: row.fresh === 1 };
  }

  /** Garde la réponse d'une source et retourne sa date ; `null` si le livre n'est plus modifiable. */
  saveMetadataSource(ownerId: number, id: number, source: string, payload: string, confidence: number): string | null {
    const row = this.db
      .prepare<[string, string, number, number, number], { fetched_at: string }>(
        `INSERT INTO metadata_sources (book_id, source, payload, confidence)
         SELECT book_id, ?, ?, ? FROM ${LIBRARY} WHERE id = ? AND user_id = ? AND can_edit
         ON CONFLICT (book_id, source) DO UPDATE
           SET payload = excluded.payload, confidence = excluded.confidence, fetched_at = datetime('now')
         RETURNING fetched_at`,
      )
      .get(source, payload, confidence, id, ownerId);
    return row?.fetched_at ?? null;
  }

  setStatus(ownerId: number, id: number, status: BookStatus): BookRecord | undefined {
    const run = this.db.transaction((): BookRecord | undefined => {
      const previous = this.findById(ownerId, id)?.status;
      if (previous === undefined) return undefined;
      this.db
        .prepare(
          `UPDATE library_entries SET status = ?, status_source = 'manual', updated_at = datetime('now'), read_on_site_at = ? WHERE ${VISIBLE_ENTRY}`,
        )
        .run(status, status === 'read' ? Math.floor(Date.now() / 1000) : null, id, ownerId);
      if (status === 'read' && previous !== 'read') flagNextVolume(this.db, ownerId, id);
      return this.findById(ownerId, id);
    });
    return run.immediate();
  }

  /** Marque le livre à envoyer, ou annule l'envoi. `devices` : accès des liseuses choisies, `null` pour toutes (`queueSend`). */
  setSyncEnabled(ownerId: number, id: number, enabled: boolean, devices: readonly number[] | null = null): boolean {
    const run = this.db.transaction(() => (enabled ? queueSend : cancelSend)(this.db, ownerId, id, devices));
    return run.immediate();
  }

  /** Envois de ces livres aux liseuses reconnues. */
  mapSendTargets(ownerId: number, ids: number[]): Map<number, SendTarget[]> {
    return mapSendTargets(this.db, ownerId, ids);
  }

  mapQueuedAt(ownerId: number, ids: number[], view: DeviceView): Map<number, number> {
    return mapQueuedAt(this.db, ownerId, ids, view);
  }

  lastSendChoice(ownerId: number): number[] | null {
    return lastSendChoice(this.db, ownerId);
  }

  saveSendChoice(ownerId: number, devices: readonly number[] | null): void {
    saveSendChoice(this.db, ownerId, devices);
  }

  /** Livre entièrement envoyé à cette liseuse : il quitte son catalogue jusqu'à ce qu'on le lui renvoie. */
  markSent(ownerId: number, id: number, view: DeviceView = null): boolean {
    const run = this.db.transaction(() => recordArrival(this.db, ownerId, id, view));
    return run.immediate();
  }

  /**
   * La liseuse confirme avoir reçu ces fichiers (empreintes partielles, en minuscules) : même effet que `markSent` pour les
   * livres qu'elle attend. Seule la version courante compte, ou celle que seul le marquage a remplacée : un livre corrigé
   * entre-temps reste à envoyer. Les versions d'un CBZ ont souvent la même empreinte partielle ; ce compte doit alors avoir téléchargé la version courante.
   */
  markDelivered(ownerId: number, partialHashes: Iterable<string>, view: DeviceView = null): void {
    const run = this.db.transaction((): void => {
      const books = this.db
        .prepare<{ ownerId: number; hashes: string }, { id: number }>(
          `SELECT DISTINCT b.id FROM ${LIBRARY} b JOIN document_hashes h ON h.book_id = b.book_id AND (h.is_current OR h.only_marked_since)
            WHERE b.user_id = @ownerId AND b.deleted_at IS NULL AND ${offeredTo(view, 'b.')}
              AND h.partial_md5 IN (SELECT value FROM json_each(@hashes))
              AND (NOT EXISTS (SELECT 1 FROM document_hashes o
                                WHERE o.book_id = h.book_id AND o.partial_md5 = h.partial_md5 AND NOT (o.is_current OR o.only_marked_since))
                   OR EXISTS (SELECT 1 FROM received_files r WHERE r.user_id = b.user_id AND r.hash_md5 = h.hash_md5))`,
        )
        .all({ ownerId, hashes: JSON.stringify([...partialHashes]) });
      for (const { id } of books) recordArrival(this.db, ownerId, id, view);
    });
    run.immediate();
  }

  /** Le compte a téléchargé cette version : elle reste reconnue sur sa liseuse, quoi que devienne le livre. */
  markReceived(ownerId: number, hashMd5: string): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO received_files (user_id, hash_md5, book_id)
         SELECT u.id, h.hash_md5, h.book_id FROM users u JOIN document_hashes h WHERE u.id = ? AND h.hash_md5 = ?`,
      )
      .run(ownerId, hashMd5);
  }

  /** Avec qui ce compte partage un livre qu'il détient. `409` dans la bibliothèque commune. */
  shareOf(ownerId: number, id: number): Share {
    if (this.requireShareable(ownerId, id).shared) return 'all';
    return this.db.prepare<[number], number>('SELECT user_id FROM entry_shares WHERE entry_id = ? ORDER BY user_id').pluck().all(id);
  }

  private requireShareable(ownerId: number, id: number): BookRecord {
    const book = this.findById(ownerId, id);
    if (!book) throw new HttpError(404, 'book.notFound');
    if (!book.can_share) throw book.can_edit ? new HttpError(409, 'book.commonLibrary') : new HttpError(403, 'book.notHolder');
    return book;
  }

  /** Partage un livre détenu avec tous les comptes ou des comptes choisis, ou cesse de le partager (liste vide). `409` dans la bibliothèque commune. */
  setShare(ownerId: number, id: number, share: Share): BookRecord {
    const run = this.db.transaction((): BookRecord => {
      this.requireShareable(ownerId, id);
      this.db.prepare('UPDATE library_entries SET shared = ? WHERE id = ?').run(share === 'all' ? 1 : 0, id);
      const users = JSON.stringify(share === 'all' ? [] : share);
      this.db.prepare('DELETE FROM entry_shares WHERE entry_id = ? AND user_id NOT IN (SELECT value FROM json_each(?))').run(id, users);
      const { changes } = this.db
        .prepare(
          `INSERT INTO entry_shares (entry_id, user_id) SELECT ?, u.id FROM users u WHERE u.id != ? AND u.id IN (SELECT value FROM json_each(?))
           ON CONFLICT (entry_id, user_id) DO UPDATE SET user_id = excluded.user_id`,
        )
        .run(id, ownerId, users);
      if (share !== 'all' && changes !== new Set(share).size) throw new HttpError(404, 'account.notFound');
      return this.requireBook(ownerId, id);
    });
    return run.immediate();
  }

  /**
   * Met à la corbeille. Mode séparé : le livre quitte la bibliothèque de ce compte, et celle des autres si lui seul le
   * partageait ; il lui reste visible si un autre le partage. Mode commun : il est retiré pour tous.
   */
  softDelete(ownerId: number, id: number): boolean {
    const run = this.db.transaction((): boolean => {
      const book = this.findById(ownerId, id);
      if (!book) throw new HttpError(404, 'book.notFound');
      if (!book.can_delete) throw new HttpError(403, book.can_edit ? 'book.deleteForbidden' : 'book.notHolder');
      rememberRemovals(this.db, ownerId, [book.book_id]);
      const result = this.db
        .prepare(
          `UPDATE library_entries SET deleted_at = datetime('now'), updated_at = datetime('now')
            WHERE book_id = ? AND ${CONCERNED} AND held_at IS NOT NULL AND deleted_at IS NULL`,
        )
        .run(book.book_id, ownerId);
      return result.changes > 0;
    });
    return run.immediate();
  }

  /**
   * Sort un livre de la corbeille, avec le partage qu'il avait. En mode commun, il revient pour tous ; un détenteur qui
   * l'avait mis à la corbeille avant les autres, en mode séparé, l'y garde.
   */
  restore(ownerId: number, id: number): BookRecord | undefined {
    const run = this.db.transaction((): BookRecord | undefined => {
      const entry = this.findTrashed(id);
      if (entry?.user_id !== ownerId) return undefined;
      this.db
        .prepare(
          `UPDATE library_entries SET deleted_at = NULL, updated_at = datetime('now')
            WHERE book_id = ? AND ${CONCERNED} AND deleted_at = ?`,
        )
        .run(entry.book_id, ownerId, entry.trashed_at);
      liftRestored(this.db, ownerId, entry.book_id);
      return this.requireBook(ownerId, id);
    });
    return run.immediate();
  }

  /** Alias de hash d'un livre depuis son ajout par ce compte (courant en premier). */
  listHashes(ownerId: number, id: number): Array<{ hash_md5: string; is_current: number }> {
    return this.db
      .prepare<[number, number], { hash_md5: string; is_current: number }>(
        `SELECT h.hash_md5, h.is_current FROM document_hashes h
           JOIN ${LIBRARY} b ON b.book_id = h.book_id
          WHERE b.id = ? AND b.user_id = ? AND ${KNOWN_HASH}
          ORDER BY h.is_current DESC, h.created_at DESC`,
      )
      .all(id, ownerId);
  }
}
