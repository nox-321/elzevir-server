import { assignUniqueSlugs, type SluggedItem } from '../lib/slug.js';
import type { DeviceView } from '../repos/sends.js';
import type { BooksRepo, OpdsAuthorSummary, OpdsSeriesSummary } from '../repos/books.js';

interface CachedSlugMap<T> {
  stamp: string;
  entries: SluggedItem<T>[];
  bySlug: Map<string, T>;
}

const MAX_CACHES = 500;

function putBounded<T>(cache: Map<string, CachedSlugMap<T>>, key: string, entry: CachedSlugMap<T>): void {
  if (!cache.has(key) && cache.size >= MAX_CACHES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, entry);
}

/**
 * Cache mémoire par catalogue (compte et liseuse) pour la résolution slug → série / auteur.
 * Invalidé automatiquement dès qu'une écriture survient en base (empreinte O(1) `mutationStamp()`).
 */
export class OpdsSlugCache {
  private readonly seriesCache = new Map<string, CachedSlugMap<OpdsSeriesSummary>>();
  private readonly authorsCache = new Map<string, CachedSlugMap<OpdsAuthorSummary>>();

  constructor(private readonly books: BooksRepo) {}

  private getSeriesSnapshot(ownerId: number, view: DeviceView): CachedSlugMap<OpdsSeriesSummary> {
    const key = `${ownerId}:${view ?? ''}`;
    const stamp = this.books.mutationStamp();
    const cached = this.seriesCache.get(key);
    if (cached && cached.stamp === stamp) return cached;
    const entries = assignUniqueSlugs(this.books.listOpdsSeries(ownerId, { forDevice: view }), (item) => item.series);
    const bySlug = new Map(entries.map((entry) => [entry.slug, entry.item]));
    const fresh: CachedSlugMap<OpdsSeriesSummary> = { stamp, entries, bySlug };
    putBounded(this.seriesCache, key, fresh);
    return fresh;
  }

  private getAuthorsSnapshot(ownerId: number, view: DeviceView): CachedSlugMap<OpdsAuthorSummary> {
    const key = `${ownerId}:${view ?? ''}`;
    const stamp = this.books.mutationStamp();
    const cached = this.authorsCache.get(key);
    if (cached && cached.stamp === stamp) return cached;
    const entries = assignUniqueSlugs(this.books.listOpdsAuthors(ownerId, { forDevice: view }), (item) => item.file_as);
    const bySlug = new Map(entries.map((entry) => [entry.slug, entry.item]));
    const fresh: CachedSlugMap<OpdsAuthorSummary> = { stamp, entries, bySlug };
    putBounded(this.authorsCache, key, fresh);
    return fresh;
  }

  listSeries(ownerId: number, view: DeviceView): SluggedItem<OpdsSeriesSummary>[] {
    return this.getSeriesSnapshot(ownerId, view).entries;
  }

  resolveSeries(ownerId: number, view: DeviceView, slug: string): OpdsSeriesSummary | undefined {
    return this.getSeriesSnapshot(ownerId, view).bySlug.get(slug);
  }

  listAuthors(ownerId: number, view: DeviceView): SluggedItem<OpdsAuthorSummary>[] {
    return this.getAuthorsSnapshot(ownerId, view).entries;
  }

  resolveAuthor(ownerId: number, view: DeviceView, slug: string): OpdsAuthorSummary | undefined {
    return this.getAuthorsSnapshot(ownerId, view).bySlug.get(slug);
  }
}
