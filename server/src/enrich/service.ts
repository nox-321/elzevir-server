import type { Config } from '../config.js';
import { HttpError } from '../lib/errors.js';
import type { BookRecord, BooksRepo } from '../repos/books.js';
import { findGoogleBooksByIsbn, googleCoverCheck, searchGoogleBooks } from './googlebooks.js';
import { SourceError, fetchCover, type CoverUrlCheck, type DownloadedCover, type Fetch } from './http.js';
import { findOpenLibraryByIsbn, openLibraryCoverCheck, searchOpenLibrary } from './openlibrary.js';
import { buildCovers, buildProposals, type SourcedMatch } from './proposals.js';
import { selectMatch } from './select.js';
import { fold, toIsbn13 } from './text.js';
import {
  ENRICH_SOURCES,
  type BookQuery,
  type Candidate,
  type EnrichResult,
  type EnrichSource,
  type SourceMatch,
  type SourceStatus,
} from './types.js';

const SOURCE_TIMEOUT_MS = 8_000;
/** À augmenter quand la forme de `SourceMatch` change : les anciennes réponses en cache sont alors ignorées. */
const CACHE_VERSION = 1;

type EnrichConfig = Pick<
  Config,
  'googleBooksApiKey' | 'openLibraryUrl' | 'openLibraryCoversUrl' | 'googleBooksUrl' | 'googleCoversUrl'
>;

export interface EnrichDeps {
  config: EnrichConfig;
  books: BooksRepo;
  fetch?: Fetch;
  /** Délai total accordé à chaque source, et à une couverture. */
  timeoutMs?: number;
}

interface SourceClient {
  byIsbn: (isbn: string, signal: AbortSignal) => Promise<Candidate[]>;
  byTitle: (book: BookQuery, signal: AbortSignal) => Promise<Candidate[]>;
}

interface CachedAnswer {
  query: string;
  match: SourceMatch | null;
  fetchedAt: string;
  fresh: boolean;
}

interface SourceAnswer {
  status: SourceStatus;
  match: SourceMatch | null;
}

/** Ce dont dépend la recherche : si la fiche change sur ces points, la réponse en cache ne vaut plus. */
function cacheKey(book: BookQuery): string {
  return JSON.stringify([
    CACHE_VERSION,
    book.isbn && toIsbn13(book.isbn),
    fold(book.title),
    book.authors.map((author) => fold(author.name)),
    book.language,
    book.series_index,
  ]);
}

/** Cherche un livre dans Open Library et Google Books et propose des corrections. Ne modifie jamais la fiche. */
export class EnrichService {
  private readonly books: BooksRepo;
  private readonly fetchFn: Fetch;
  private readonly timeoutMs: number;
  /** `null` : source non configurée. */
  private readonly clients: Record<EnrichSource, SourceClient | null>;
  private readonly coverChecks: Record<EnrichSource, CoverUrlCheck>;

  constructor({ config, books, fetch: fetchFn = fetch, timeoutMs = SOURCE_TIMEOUT_MS }: EnrichDeps) {
    this.books = books;
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
    const openLibrary = { baseUrl: config.openLibraryUrl, coversUrl: config.openLibraryCoversUrl };
    const google = config.googleBooksApiKey === null
      ? null
      : { baseUrl: config.googleBooksUrl, coversUrl: config.googleCoversUrl, apiKey: config.googleBooksApiKey };
    this.clients = {
      openlibrary: {
        byIsbn: (isbn, signal) => findOpenLibraryByIsbn(fetchFn, openLibrary, isbn, signal),
        byTitle: (book, signal) => searchOpenLibrary(fetchFn, openLibrary, book, signal),
      },
      googlebooks: google && {
        byIsbn: (isbn, signal) => findGoogleBooksByIsbn(fetchFn, google, isbn, signal),
        byTitle: (book, signal) => searchGoogleBooks(fetchFn, google, book, signal),
      },
    };
    this.coverChecks = {
      openlibrary: openLibraryCoverCheck(config.openLibraryCoversUrl),
      googlebooks: googleCoverCheck(config.googleCoversUrl),
    };
  }

  /** Vrai si `enrich` devra appeler au moins une source. */
  needsNetwork(ownerId: number, book: BookRecord, refresh: boolean): boolean {
    return ENRICH_SOURCES.some((source) => this.clients[source] !== null && (refresh || !this.isUsable(this.readCache(ownerId, book.id, source), book)));
  }

  async enrich(ownerId: number, book: BookRecord, refresh: boolean): Promise<EnrichResult> {
    const answers = await Promise.all(ENRICH_SOURCES.map((source) => this.ask(ownerId, book, source, refresh)));
    const matches = answers.flatMap(({ status, match }): SourcedMatch[] => (match ? [{ source: status.source, match }] : []));
    return {
      proposals: buildProposals(book, matches),
      covers: buildCovers(book, matches),
      sources: answers.map((answer) => answer.status),
    };
  }

  /** Télécharge la couverture trouvée lors de la dernière recherche. L'adresse vient du cache, jamais du client. */
  async downloadCover(ownerId: number, bookId: number, source: EnrichSource): Promise<DownloadedCover> {
    const address = this.readCache(ownerId, bookId, source)?.match?.coverUrl;
    if (!address) throw new HttpError(404, 'enrich.noCover');
    try {
      return await fetchCover(this.fetchFn, address, this.coverChecks[source], AbortSignal.timeout(this.timeoutMs));
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      console.warn(`[enrichissement] Couverture ${source} : ${error.message}.`);
      throw new HttpError(502, 'enrich.coverFailed');
    }
  }

  private isUsable(cached: CachedAnswer | null, book: BookRecord): cached is CachedAnswer {
    return cached !== null && cached.fresh && cached.query === cacheKey(book);
  }

  private readCache(ownerId: number, bookId: number, source: EnrichSource): CachedAnswer | null {
    const row = this.books.findMetadataSource(ownerId, bookId, source);
    if (!row) return null;
    try {
      const { query, match } = JSON.parse(row.payload) as Pick<CachedAnswer, 'query' | 'match'>;
      return { query, match, fetchedAt: row.fetched_at, fresh: row.fresh };
    } catch {
      return null;
    }
  }

  private async ask(ownerId: number, book: BookRecord, source: EnrichSource, refresh: boolean): Promise<SourceAnswer> {
    const client = this.clients[source];
    const blank: SourceStatus = { source, state: 'not_configured', reason: null, match: null, fetched_at: null, cached: false };
    if (client === null) return { status: blank, match: null };

    const cached = this.readCache(ownerId, book.id, source);
    const known = (answer: Pick<CachedAnswer, 'match' | 'fetchedAt'>, isCached: boolean): SourceAnswer => ({
      status: { ...blank, state: answer.match ? 'ok' : 'empty', match: answer.match?.kind ?? null, fetched_at: answer.fetchedAt, cached: isCached },
      match: answer.match,
    });
    if (!refresh && this.isUsable(cached, book)) return known(cached, true);

    try {
      const match = await this.search(client, book).catch((error: unknown) => {
        if (error instanceof SourceError) throw error;
        // Nom seul : le message pourrait citer un en-tête, donc la clé.
        throw new SourceError('invalid', `erreur inattendue (${error instanceof Error ? error.name : 'inconnue'})`);
      });
      const payload = JSON.stringify({ query: cacheKey(book), match });
      const fetchedAt = this.books.saveMetadataSource(ownerId, book.id, source, payload, match?.confidence ?? 0);
      if (fetchedAt === null) throw new HttpError(404, 'book.notFound');
      return known({ match, fetchedAt }, false);
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      console.warn(`[enrichissement] ${source} indisponible : ${error.message}.`);
      // « Actualiser » pendant une panne ne doit pas faire perdre une réponse encore valable.
      const fallback = this.isUsable(cached, book) ? known(cached, true) : { status: blank, match: null };
      return { ...fallback, status: { ...fallback.status, state: 'unavailable', reason: error.reason } };
    }
  }

  private async search(client: SourceClient, book: BookQuery): Promise<SourceMatch | null> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    const isbn = book.isbn === null ? null : toIsbn13(book.isbn);
    if (isbn !== null) {
      const match = selectMatch(book, await client.byIsbn(isbn, signal), true);
      if (match) return match;
    }
    // Un titre sans lettre ni chiffre ne se cherche pas.
    if (fold(book.title) === '') return null;
    return selectMatch(book, await client.byTitle(book, signal), false);
  }
}
