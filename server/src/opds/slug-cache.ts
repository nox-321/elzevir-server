import { assignUniqueSlugs, type SluggedItem } from '../lib/slug.js';
import type { BooksRepo, OpdsAuthorSummary, OpdsSeriesSummary } from '../repos/books.js';

interface CachedSlugMap<T> {
  stamp: string;
  entries: SluggedItem<T>[];
  bySlug: Map<string, T>;
}

const MAX_CACHE_OWNERS = 500;

function putBounded<T>(cache: Map<number, CachedSlugMap<T>>, ownerId: number, entry: CachedSlugMap<T>): void {
  if (!cache.has(ownerId) && cache.size >= MAX_CACHE_OWNERS) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(ownerId, entry);
}

/**
 * Cache mémoire par utilisateur pour la résolution slug → série / auteur.
 * Invalidé automatiquement dès qu'une écriture survient en base (empreinte O(1) `mutationStamp()`).
 */
export class OpdsSlugCache {
  private readonly seriesCache = new Map<number, CachedSlugMap<OpdsSeriesSummary>>();
  private readonly authorsCache = new Map<number, CachedSlugMap<OpdsAuthorSummary>>();

  constructor(private readonly books: BooksRepo) {}

  private getSeriesSnapshot(ownerId: number): CachedSlugMap<OpdsSeriesSummary> {
    const stamp = this.books.mutationStamp();
    const cached = this.seriesCache.get(ownerId);
    if (cached && cached.stamp === stamp) return cached;
    const entries = assignUniqueSlugs(this.books.listOpdsSeries(ownerId, { onlySync: true }), (item) => item.series);
    const bySlug = new Map(entries.map((entry) => [entry.slug, entry.item]));
    const fresh: CachedSlugMap<OpdsSeriesSummary> = { stamp, entries, bySlug };
    putBounded(this.seriesCache, ownerId, fresh);
    return fresh;
  }

  private getAuthorsSnapshot(ownerId: number): CachedSlugMap<OpdsAuthorSummary> {
    const stamp = this.books.mutationStamp();
    const cached = this.authorsCache.get(ownerId);
    if (cached && cached.stamp === stamp) return cached;
    const entries = assignUniqueSlugs(this.books.listOpdsAuthors(ownerId, { onlySync: true }), (item) => item.file_as);
    const bySlug = new Map(entries.map((entry) => [entry.slug, entry.item]));
    const fresh: CachedSlugMap<OpdsAuthorSummary> = { stamp, entries, bySlug };
    putBounded(this.authorsCache, ownerId, fresh);
    return fresh;
  }

  listSeries(ownerId: number): SluggedItem<OpdsSeriesSummary>[] {
    return this.getSeriesSnapshot(ownerId).entries;
  }

  resolveSeries(ownerId: number, slug: string): OpdsSeriesSummary | undefined {
    return this.getSeriesSnapshot(ownerId).bySlug.get(slug);
  }

  listAuthors(ownerId: number): SluggedItem<OpdsAuthorSummary>[] {
    return this.getAuthorsSnapshot(ownerId).entries;
  }

  resolveAuthor(ownerId: number, slug: string): OpdsAuthorSummary | undefined {
    return this.getAuthorsSnapshot(ownerId).bySlug.get(slug);
  }
}
