export interface PageCacheOptions {
  /** Charge une page et rend son adresse, à libérer par `close`. */
  open: (page: number, signal: AbortSignal) => Promise<string>;
  close: (url: string) => void;
}

interface Entry {
  controller: AbortController;
  promise: Promise<string>;
  url: string | null;
}

/** Pages gardées par le navigateur : seulement celles que `keep` désigne, le reste est libéré ou abandonné en route. */
export class PageCache {
  private readonly entries = new Map<number, Entry>();

  constructor(private readonly options: PageCacheOptions) {}

  /** Page déjà chargée. */
  peek(page: number): string | null {
    return this.entries.get(page)?.url ?? null;
  }

  /** Une page qui n'a pas pu être chargée est redemandée à l'appel suivant. */
  get(page: number): Promise<string> {
    const known = this.entries.get(page);
    if (known) return known.promise;
    const controller = new AbortController();
    const entry: Entry = { controller, url: null, promise: this.load(page, controller.signal) };
    this.entries.set(page, entry);
    entry.promise.then(
      (url) => {
        entry.url = url;
      },
      () => {
        if (this.entries.get(page) === entry) this.entries.delete(page);
      },
    );
    return entry.promise;
  }

  keep(pages: readonly number[]): void {
    for (const [page, entry] of this.entries) {
      if (pages.includes(page)) continue;
      this.entries.delete(page);
      entry.controller.abort();
      if (entry.url !== null) this.options.close(entry.url);
    }
  }

  private async load(page: number, signal: AbortSignal): Promise<string> {
    const url = await this.options.open(page, signal);
    if (!signal.aborted) return url;
    this.options.close(url);
    throw new Error('Page abandonnée.');
  }
}
