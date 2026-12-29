import type { BookStatus, SendDevice, SendTarget, Share } from './api';
import { t } from './i18n/language';
import { isAlreadyPending, type SendChoice } from './sending';
import { shareScope, type SharingInfo } from './sharing';

/** Livre sélectionné : l'essentiel est gardé pour survivre au changement de page et de filtre. */
export interface SelectedBook extends SharingInfo {
  id: number;
  title: string;
  sync_enabled: boolean;
  send_targets: SendTarget[];
}

export type Selection = ReadonlyMap<number, SelectedBook>;

export const EMPTY_SELECTION: Selection = new Map();

function toSelected(book: SelectedBook): SelectedBook {
  const { id, title, sync_enabled, send_targets, can_edit, can_share, can_delete, shared, shared_with, shared_elsewhere } = book;
  return { id, title, sync_enabled, send_targets, can_edit, can_share, can_delete, shared, shared_with, shared_elsewhere };
}

export function toSelection(books: readonly SelectedBook[]): Selection {
  return new Map(books.map((book) => [book.id, toSelected(book)]));
}

export function toggleBook(selection: Selection, book: SelectedBook): Selection {
  const next = new Map(selection);
  if (!next.delete(book.id)) next.set(book.id, toSelected(book));
  return next;
}

export function isPageSelected(selection: Selection, page: readonly SelectedBook[]): boolean {
  return page.length > 0 && page.every((book) => selection.has(book.id));
}

/** Coche tous les livres de la page, ou les décoche s'ils le sont déjà tous. Les autres pages ne changent pas. */
export function togglePage(selection: Selection, page: readonly SelectedBook[]): Selection {
  if (!isPageSelected(selection, page)) return new Map([...selection, ...toSelection(page)]);
  const next = new Map(selection);
  page.forEach((book) => next.delete(book.id));
  return next;
}

export function selectionTitle(count: number): string {
  return t('selection.title', { count });
}

export type BulkAction =
  /** `devices` : liseuses visées (`null`, toutes) ; `known` : celles du compte. */
  | { kind: 'sync'; enabled: boolean; devices: SendChoice; known: readonly SendDevice[] }
  | { kind: 'status'; status: BookStatus }
  | { kind: 'shelf'; shelf: { id: number; name: string }; add: boolean }
  | { kind: 'share'; share: Share }
  | { kind: 'trash' };

/** Livres de la sélection que l'action concerne : ni ceux qu'elle ne changerait pas, ni ceux d'un autre compte. */
export function concernedBooks(action: BulkAction, books: Iterable<SelectedBook>): SelectedBook[] {
  return [...books].filter((book) => {
    if (action.kind === 'trash') return book.can_delete;
    if (action.kind === 'sync') {
      return action.enabled ? !isAlreadyPending(book, action.devices, action.known) : book.sync_enabled;
    }
    if (action.kind === 'share') {
      // Avec des comptes choisis, on ne sait pas d'ici si le partage est déjà celui-là.
      const scope = book.shared ? (book.shared_with > 0 ? 'chosen' : 'all') : 'none';
      return book.can_share && (scope === 'chosen' || scope !== shareScope(action.share));
    }
    return true;
  });
}

/** « 5 livres mis à la corbeille », ou « 4 sur 5 livres mis à la corbeille » en cas d'échec partiel. */
export function bulkMessage(action: BulkAction, done: number, total: number): string {
  const partial = done !== total;
  const count = total;
  switch (action.kind) {
    case 'sync':
      if (action.enabled) return partial ? t('bulk.partial.marked', { done, count }) : t('bulk.marked', { count });
      return partial ? t('bulk.partial.unmarked', { done, count }) : t('bulk.unmarked', { count });
    case 'status': {
      const status = t(`status.${action.status}`);
      return partial ? t('bulk.partial.status', { done, count, status }) : t('bulk.status', { count, status });
    }
    case 'shelf': {
      const shelf = action.shelf.name;
      if (action.add) return partial ? t('bulk.partial.shelved', { done, count, shelf }) : t('bulk.shelved', { count, shelf });
      return partial ? t('bulk.partial.unshelved', { done, count, shelf }) : t('bulk.unshelved', { count, shelf });
    }
    case 'share':
      if (action.share === 'all') return partial ? t('bulk.partial.shared', { done, count }) : t('bulk.shared', { count });
      if (action.share.length > 0) return partial ? t('bulk.partial.sharedChosen', { done, count }) : t('bulk.sharedChosen', { count });
      return partial ? t('bulk.partial.unshared', { done, count }) : t('bulk.unshared', { count });
    case 'trash':
      return partial ? t('bulk.partial.trashed', { done, count }) : t('bulk.trashed', { count });
  }
}

export interface BatchFailure<T> {
  item: T;
  error: unknown;
}

export interface BatchResult<T> {
  done: T[];
  failed: BatchFailure<T>[];
  /** Vrai si `isFatal` a interrompu le lot ; les éléments restants n'ont pas été tentés. */
  aborted: boolean;
}

/** Applique `run` à chaque élément, l'un après l'autre. Un échec n'arrête pas les suivants, sauf s'il est fatal. */
export async function runBatch<T>(
  items: readonly T[],
  run: (item: T) => Promise<unknown>,
  options: { onProgress?: (processed: number) => void; isFatal?: (error: unknown) => boolean } = {},
): Promise<BatchResult<T>> {
  const result: BatchResult<T> = { done: [], failed: [], aborted: false };
  for (const [index, item] of items.entries()) {
    try {
      await run(item);
      result.done.push(item);
    } catch (error) {
      if (options.isFatal?.(error)) return { ...result, aborted: true };
      result.failed.push({ item, error });
    }
    options.onProgress?.(index + 1);
  }
  return result;
}
