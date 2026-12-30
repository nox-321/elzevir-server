import type { Db } from '../db.js';
import { areTitlesDifferent } from '../enrich/text.js';
import { normalizeIsbn } from '../epub/normalize.js';
import { HttpError } from '../lib/errors.js';
import { currentValues } from '../library/fields.js';
import { foldText } from '../lib/fold.js';
import { toBookRecord, type BookRecord, type BookRow, type BooksRepo, type BookStatus } from './books.js';
import { HighlightsRepo } from './highlights.js';
import { LIBRARY, NOW_MS, PRESENT, presentOn, recognizedFiles } from './library.js';
import type { ComicLocator, WebLocator } from './progress.js';

/** Ce qui rapproche deux livres, du plus sûr au moins sûr. */
export const DUPLICATE_REASONS = ['identifier', 'isbn', 'title'] as const;
export type DuplicateReason = (typeof DUPLICATE_REASONS)[number];

export interface DuplicateGroup {
  reasons: DuplicateReason[];
  books: BookRecord[];
  /**
   * Entrée → sous-groupe. Deux livres de sous-groupes différents n'ont en commun que l'ISBN, avec des titres nettement
   * différents : l'un porte sans doute l'ISBN d'un autre livre. Ils sont signalés, sans que la fusion soit proposée d'office.
   */
  clusters: Map<number, number>;
}

type Candidate = BookRow & { uuid: string; found_uuid: string | null };

/** Livre écarté : son contenu est-il celui du livre gardé ? */
export interface Merged {
  id: number;
  sameText: boolean;
}

/** Entrée d'un compte pour l'un des deux livres. */
interface Entry {
  id: number;
  status: BookStatus;
  status_source: string;
  finished_at: number | null;
  read_on_site_at: number | null;
  next_volume_done: number;
  sync_enabled: number;
  open_since: number | null;
  sent_at: string | null;
  rating: number | null;
  rating_at: number | null;
  rating_device: string | null;
  review: string | null;
  review_at: number | null;
  review_device: string | null;
}

/** ISBN-13 : un même livre peut porter l'une ou l'autre forme. */
function isbn13(raw: string | null): string | null {
  const isbn = raw === null ? null : normalizeIsbn(raw);
  if (isbn?.length !== 10) return isbn;
  const digits = `978${isbn.slice(0, 9)}`;
  const sum = [...digits].reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return digits + String((10 - (sum % 10)) % 10);
}

/** Lettres et chiffres seuls : ponctuation, accents et casse ignorés. */
const plain = (value: string): string => foldText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Mots triés : « Le Guin, Ursula » et « Ursula Le Guin » sont la même personne. */
const plainName = (value: string): string => plain(value).split(' ').sort().join(' ');

/** Rien lu, archivé sans avoir été terminé, en cours, terminé. */
function advancement({ status, finished_at: finishedAt }: Pick<Entry, 'status' | 'finished_at'>): number {
  if (status === 'read' || (status === 'archived' && finishedAt !== null)) return 3;
  return { to_read: 0, archived: 1, reading: 2 }[status];
}

const latest = <T extends number | string>(a: T | null, b: T | null): T | null => (a === null || (b !== null && b > a) ? b : a);

/**
 * Doublons : livres visibles d'un compte qui semblent être le même, et leur fusion. Rien n'est jamais fusionné sans qu'on le
 * demande, et rien n'est dit d'un livre que le compte ne voit pas.
 *
 * Fusionner garde un livre et met l'autre à la corbeille. Ses fichiers sont rattachés au livre gardé (`uploaded_files.edition`),
 * pour chaque compte qui perd l'autre de vue : une copie restée sur une liseuse est toujours reconnue, et ce qui se rattache par
 * empreinte (progression, surlignages, temps de lecture) suit sans être recopié. Le reste est réuni ici.
 */
export class DuplicatesRepo {
  constructor(
    private readonly db: Db,
    private readonly books: BooksRepo,
  ) {}

  /** Groupes de livres qui semblent être le même, sans ceux que le compte a dits différents. */
  list(userId: number): DuplicateGroup[] {
    const candidates = this.db
      .prepare<[number], Candidate>(
        `SELECT b.*, k.uuid, k.found_uuid FROM ${LIBRARY} b JOIN books k ON k.id = b.book_id
          WHERE b.user_id = ? AND b.deleted_at IS NULL ORDER BY b.sort_title COLLATE NOCASE, b.id`,
      )
      .all(userId);
    const dismissed = new Set(
      this.db
        .prepare<[number], { book_a: number; book_b: number }>('SELECT book_a, book_b FROM not_duplicates WHERE user_id = ?')
        .all(userId)
        .map(({ book_a: a, book_b: b }) => `${a} ${b}`),
    );
    const isDismissed = (a: Candidate, b: Candidate) => dismissed.has(`${Math.min(a.book_id, b.book_id)} ${Math.max(a.book_id, b.book_id)}`);

    const createSets = () => {
      const parents = candidates.map((_, index) => index);
      const find = (index: number): number => {
        let root = index;
        while (parents[root] !== root) root = parents[root]!;
        parents[index] = root;
        return root;
      };
      return { parents, find };
    };
    const { parents, find } = createSets();
    const likely = createSets();
    const reasons = new Map<number, Set<DuplicateReason>>();
    const link = (reason: DuplicateReason, keysOf: (book: Candidate) => string[], differ?: (a: Candidate, b: Candidate) => boolean): void => {
      const buckets = new Map<string, number[]>();
      candidates.forEach((book, index) => {
        for (const key of new Set(keysOf(book))) buckets.set(key, [...(buckets.get(key) ?? []), index]);
      });
      for (const bucket of buckets.values()) {
        bucket.forEach((a, position) => {
          for (const b of bucket.slice(position + 1)) {
            const [first, second] = [candidates[a]!, candidates[b]!];
            const isLinked = find(a) === find(b) && reasons.get(find(a))?.has(reason);
            if ((isLinked && likely.find(a) === likely.find(b)) || isDismissed(first, second) || differ?.(first, second)) continue;
            if (reason !== 'isbn' || !areTitlesDifferent(first.title, second.title)) likely.parents[likely.find(b)] = likely.find(a);
            if (isLinked) continue;
            const [kept, merged] = [find(a), find(b)];
            parents[merged] = kept;
            reasons.set(kept, new Set([...(reasons.get(kept) ?? []), ...(reasons.get(merged) ?? []), reason]));
          }
        });
      }
    };
    // Deux tomes portent souvent le titre de leur série, ou l'ISBN de leur coffret.
    const otherVolume = (a: Candidate, b: Candidate) => a.series_index !== null && b.series_index !== null && a.series_index !== b.series_index;
    link('identifier', ({ uuid, found_uuid: found }) => (found ? [uuid, found] : [uuid]));
    link('isbn', ({ isbn }) => [isbn13(isbn)].filter((key) => key !== null), otherVolume);
    link(
      'title',
      ({ title, authors_json: authorsJson }) => {
        const key = plain(title);
        if (key === '') return [];
        const authors = (JSON.parse(authorsJson) as Array<{ name: string }>).map(({ name }) => plainName(name)).filter(Boolean);
        return (authors.length > 0 ? authors : ['']).map((author) => JSON.stringify([key, author]));
      },
      otherVolume,
    );

    const groups = new Map<number, Candidate[]>();
    const clusters = new Map<number, number>();
    candidates.forEach((book, index) => {
      groups.set(find(index), [...(groups.get(find(index)) ?? []), book]);
      clusters.set(book.id, likely.find(index));
    });
    return [...groups]
      .filter(([, books]) => books.length > 1)
      .map(([root, books]) => ({
        reasons: DUPLICATE_REASONS.filter((reason) => reasons.get(root)?.has(reason)),
        books: books.map(({ uuid: _uuid, found_uuid: _found, ...row }) => toBookRecord(row)),
        clusters: new Map(books.map(({ id }) => [id, clusters.get(id)!])),
      }));
  }

  /** Nombre de livres en double : tous ceux des groupes. */
  countBooks(userId: number): number {
    return this.list(userId).reduce((total, { books }) => total + books.length, 0);
  }

  /** Ce compte peut-il écarter ce livre ? Partagé aussi par un autre, il resterait visible : c'est lui qu'il faut garder. */
  static canRemove({ can_delete: canDelete, shared_elsewhere: elsewhere, can_share: isPrivate }: BookRecord): boolean {
    return canDelete && !(isPrivate && elsewhere);
  }

  /** Ces livres sont différents : ils ne sont plus rapprochés l'un de l'autre. */
  dismiss(userId: number, ids: readonly number[]): void {
    const run = this.db.transaction((): void => {
      const bookIds = ids.map((id) => this.requireBook(userId, id).book_id).sort((a, b) => a - b);
      const add = this.db.prepare('INSERT OR IGNORE INTO not_duplicates (user_id, book_a, book_b) VALUES (?, ?, ?)');
      bookIds.forEach((a, index) => bookIds.slice(index + 1).forEach((b) => add.run(userId, a, b)));
    });
    run.immediate();
  }

  /**
   * Garde `keepId` et met les autres à la corbeille, après avoir réuni ce qu'on en sait, pour chaque compte qui les voyait. Tout
   * ou rien. `409` si ces livres ne sont plus proposés ensemble. `keepPages` : nombre de pages du livre gardé, s'il en a.
   */
  merge(userId: number, keepId: number, others: readonly Merged[], keepPages: number | null = null): void {
    const run = this.db.transaction((): void => {
      const group = this.list(userId).find(({ books }) => books.some(({ id }) => id === keepId));
      if (!group || others.length === 0 || others.some(({ id }) => id === keepId || !group.books.some((book) => book.id === id))) {
        throw new HttpError(409, 'duplicates.stale');
      }
      for (const other of others) this.mergeOne(userId, keepId, other, keepPages);
    });
    run.immediate();
  }

  private mergeOne(userId: number, keepId: number, { id, sameText }: Merged, keepPages: number | null): void {
    const keep = this.requireBook(userId, keepId);
    const other = this.requireBook(userId, id);
    if (!DuplicatesRepo.canRemove(other)) throw new HttpError(403, other.can_delete ? 'duplicates.sharedElsewhere' : 'book.notHolder');
    const [from, to] = [other.book_id, keep.book_id];

    const files = this.db
      .prepare<{ from: number }, { user_id: number; hash_md5: string; partial_md5: string | null; edition: string | null; same_text: number }>(
        `SELECT user_id, hash_md5, partial_md5, edition, same_text FROM (${recognizedFiles('b.book_id = @from')})`,
      )
      .all({ from });
    const viewers = this.viewers(from);

    // Ceux qui voyaient l'un doivent voir l'autre.
    if (keep.can_share) {
      const [given, kept] = [this.books.shareOf(userId, id), this.books.shareOf(userId, keepId)];
      if (given.length > 0) this.books.setShare(userId, keepId, given === 'all' || kept === 'all' ? 'all' : [...new Set([...kept, ...given])]);
    }
    // Bibliothèque commune : ses détenteurs le deviennent de l'autre, pour ne rien perdre si chacun reprend la sienne.
    const holders = this.db
      .prepare<{ from: number; to: number }, number>(
        `UPDATE library_entries SET held_at = ${NOW_MS},
                shared = (SELECT o.shared FROM library_entries o WHERE o.book_id = @from AND o.user_id = library_entries.user_id)
          WHERE book_id = @to AND held_at IS NULL AND (SELECT mode FROM library_mode) = 'shared'
            AND user_id IN (SELECT user_id FROM library_entries WHERE book_id = @from AND held_at IS NOT NULL AND deleted_at IS NULL)
         RETURNING id`,
      )
      .pluck()
      .all({ from, to });
    this.db
      .prepare(
        `INSERT OR IGNORE INTO entry_shares (entry_id, user_id)
         SELECT k.id, s.user_id FROM library_entries k JOIN library_entries o ON o.user_id = k.user_id AND o.book_id = ?
           JOIN entry_shares s ON s.entry_id = o.id WHERE k.id IN (SELECT value FROM json_each(?))`,
      )
      .run(from, JSON.stringify(holders));
    this.books.softDelete(userId, id);

    const [still, reached] = [this.viewers(from), this.viewers(to)];
    const uuids = { from: this.books.uuidOf(from), to: this.books.uuidOf(to) };
    const attach = this.db.prepare(
      `INSERT INTO uploaded_files (user_id, hash_md5, partial_md5, book_id, edition, same_text)
       VALUES (@userId, @hash, @partial, @to, @edition, @sameText)
       ON CONFLICT (user_id, hash_md5) DO UPDATE SET book_id = excluded.book_id, edition = excluded.edition, same_text = excluded.same_text
         WHERE uploaded_files.book_id = @from`,
    );
    for (const viewer of viewers) {
      if (still.has(viewer) || !reached.has(viewer)) continue;
      for (const file of files) {
        if (file.user_id !== viewer) continue;
        const edition = file.edition ?? uuids.from;
        attach.run({
          userId: viewer, from, to, hash: file.hash_md5, partial: file.partial_md5 ?? file.hash_md5,
          edition: edition === uuids.to ? null : edition, sameText: sameText && file.same_text === 1 ? 1 : 0,
        });
      }
      this.combineEntries(viewer, from, to);
      this.combineShelves(viewer, from, to);
      this.combineWebProgress(viewer, from, to, sameText, keepPages);
      new HighlightsRepo(this.db).move(viewer, from, to, sameText);
      this.combineProposals(viewer, from, to);
    }
  }

  private requireBook(userId: number, id: number): BookRecord {
    const book = this.books.findById(userId, id);
    if (!book) throw new HttpError(404, 'book.notFound');
    return book;
  }

  /** Comptes qui voient ce livre. */
  private viewers(bookId: number): Set<number> {
    const rows = this.db.prepare<[number], { user_id: number }>(`SELECT user_id FROM ${LIBRARY} WHERE book_id = ? AND deleted_at IS NULL`).all(bookId);
    return new Set(rows.map(({ user_id: id }) => id));
  }

  /** État, date de fin, envois, note et avis. Le plus avancé ou le plus récent l'emporte ; à égalité, le livre gardé. */
  private combineEntries(userId: number, from: number, to: number): void {
    const find = this.db.prepare<[number, number], Entry>('SELECT * FROM library_entries WHERE user_id = ? AND book_id = ?');
    const [other, keep] = [find.get(userId, from), find.get(userId, to)];
    if (!other || !keep) return;

    const { status, status_source: source } = advancement(other) > advancement(keep) ? other : keep;
    const finishedAt = Math.max(advancement(other), advancement(keep)) === 3 ? latest(keep.finished_at, other.finished_at) : keep.finished_at;
    this.db.prepare('UPDATE library_entries SET status = ?, status_source = ? WHERE id = ?').run(status, source, keep.id);
    // À part : `entries_finished` date de maintenant un livre qui devient terminé.
    this.db
      .prepare('UPDATE library_entries SET finished_at = ?, read_on_site_at = ?, next_volume_done = ?, sent_at = ? WHERE id = ?')
      .run(finishedAt, status === 'read' ? latest(keep.read_on_site_at, other.read_on_site_at) : null, Math.max(keep.next_volume_done, other.next_volume_done), latest(keep.sent_at, other.sent_at), keep.id);

    const rated = keep.rating === null || (other.rating !== null && (other.rating_at ?? 0) > (keep.rating_at ?? 0)) ? other : keep;
    this.db
      .prepare('UPDATE library_entries SET rating = ?, rating_at = ?, rating_device = ? WHERE id = ?')
      .run(rated.rating, rated.rating_at, rated.rating_device, keep.id);
    const [recent, older] = keep.review === null || (other.review !== null && (other.review_at ?? 0) > (keep.review_at ?? 0)) ? [other, keep] : [keep, other];
    const both = recent.review !== null && older.review !== null && !recent.review.includes(older.review);
    this.db
      .prepare('UPDATE library_entries SET review = ?, review_at = ?, review_device = ? WHERE id = ?')
      // Deux avis réunis n'ont été écrits tels quels sur aucune liseuse.
      .run(both ? `${recent.review}\n\n${older.review}` : recent.review, recent.review_at, both ? null : recent.review_device, keep.id);

    this.combineSends(keep, other);
  }

  /** Réceptions réunies ; une attente ne passe au livre gardé que si la liseuse n'a ni l'un ni l'autre. */
  private combineSends(keep: Entry, other: Entry): void {
    const params = { keep: keep.id, other: other.id };
    this.db
      .prepare(
        `INSERT INTO book_send_targets (entry_id, token_id, received_at)
         SELECT @keep, token_id, received_at FROM book_send_targets WHERE entry_id = @other AND received_at IS NOT NULL
         ON CONFLICT (entry_id, token_id) DO UPDATE SET received_at = MAX(COALESCE(received_at, 0), excluded.received_at)`,
      )
      .run(params);
    if (other.sync_enabled === 0) return;
    const waiting = (entryId: number) =>
      this.db
        .prepare<[number], { token_id: number; queued_at: number }>('SELECT token_id, queued_at FROM book_send_targets WHERE entry_id = ? AND queued_at IS NOT NULL')
        .all(entryId);
    const isPresent = (condition: string) => this.db.prepare(`SELECT 1 FROM ${LIBRARY} b WHERE b.id = ? AND ${condition}`).get(keep.id) !== undefined;
    const [mine, theirs] = [waiting(keep.id), waiting(other.id)];
    // Livre gardé promis à la première liseuse servie : une attente nommée l'ôterait aux autres.
    if (keep.sync_enabled === 1 && mine.length === 0) return;
    let added = false;
    for (const { token_id: token, queued_at: queuedAt } of theirs) {
      if (isPresent(presentOn(String(token)))) continue;
      this.db
        .prepare(
          `INSERT INTO book_send_targets (entry_id, token_id, queued_at) VALUES (?, ?, ?)
           ON CONFLICT (entry_id, token_id) DO UPDATE SET queued_at = COALESCE(queued_at, excluded.queued_at)`,
        )
        .run(keep.id, token, queuedAt);
      added = true;
    }
    const firstServed = theirs.length === 0 && keep.sync_enabled === 0 && !isPresent(PRESENT);
    if (!added && !firstServed) return;
    this.db
      .prepare('UPDATE library_entries SET sync_enabled = 1, open_since = COALESCE(MIN(open_since, @since), open_since, @since) WHERE id = @keep')
      .run({ keep: keep.id, since: other.open_since });
  }

  private combineShelves(userId: number, from: number, to: number): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, position)
         SELECT s.shelf_id, @to, s.position FROM shelf_books s JOIN shelves k ON k.id = s.shelf_id
          WHERE k.user_id = @userId AND s.book_id = @from`,
      )
      .run({ userId, from, to });
  }

  /** Position du lecteur web la plus avancée. Prise dans un autre contenu, elle ne vaut que par son pourcentage. */
  private combineWebProgress(userId: number, from: number, to: number, sameText: boolean, keepPages: number | null): void {
    const find = this.db.prepare<[number, number], { percentage: number; locator: string; updated_at: number }>(
      'SELECT percentage, locator, updated_at FROM web_progress WHERE user_id = ? AND book_id = ?',
    );
    const [other, keep] = [find.get(userId, from), find.get(userId, to)];
    if (!other || (keep && keep.percentage >= other.percentage)) return;
    let { locator } = other;
    if (!sameText) {
      const converted: WebLocator | ComicLocator =
        keepPages === null
          ? // Aucune partie du livre n'a d'adresse vide : le lecteur se rabat sur le pourcentage.
            { href: '', progression: 0, cfi: 'epubcfi(/6/2)' }
          : { page: Math.min(keepPages, Math.max(1, Math.round(other.percentage * keepPages))), pages: keepPages };
      locator = JSON.stringify(converted);
    }
    this.db
      .prepare('INSERT OR REPLACE INTO web_progress (user_id, book_id, percentage, locator, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, to, other.percentage, locator, other.updated_at);
  }

  /** Corrections faites sur les liseuses : les réponses données restent, celles en attente aussi si la fiche gardée en diffère. */
  private combineProposals(userId: number, from: number, to: number): void {
    const params = { userId, from, to };
    this.db
      .prepare(
        `INSERT OR IGNORE INTO metadata_ignored (user_id, book_id, field, value)
         SELECT user_id, @to, field, value FROM metadata_ignored WHERE user_id = @userId AND book_id = @from`,
      )
      .run(params);
    const row = this.db.prepare<[number], BookRow>('SELECT * FROM books WHERE id = ?').get(to);
    if (!row) return;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO metadata_proposals (user_id, book_id, device_id, field, value, pending, received_at)
         SELECT p.user_id, @to, p.device_id, p.field, p.value,
                p.pending AND p.value IS NOT json_extract(@current, '$.' || p.field)
                  AND NOT EXISTS (SELECT 1 FROM metadata_ignored i
                                   WHERE i.user_id = p.user_id AND i.book_id = @to AND i.field = p.field AND i.value = p.value),
                p.received_at
           FROM metadata_proposals p WHERE p.user_id = @userId AND p.book_id = @from`,
      )
      .run({ ...params, current: JSON.stringify(currentValues(toBookRecord(row))) });
  }
}
