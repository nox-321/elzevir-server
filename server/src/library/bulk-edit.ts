import { setTimeout as sleep } from 'node:timers/promises';
import { editBook, type BookPatch } from '../epub/edit.js';
import type { EpubContext } from '../epub/types.js';
import { HttpError } from '../lib/errors.js';
import type { BookRecord } from '../repos/books.js';
import type { BulkChanges, BulkEditOverview, BulkEditReason, BulkEditsRepo, BulkEditStep } from '../repos/bulk-edits.js';
import { MARGIN_BYTES, NoSpaceError, freeBytes as readFreeBytes, isFull } from '../server-backup/space.js';
import { changeTags } from './tags.js';

const WAIT_MS = 1_000;

export interface BulkEditorDeps {
  epub: EpubContext;
  repo: BulkEditsRepo;
  /** Une sauvegarde du serveur est en cours : des livres qui changent l'obligeraient à les recopier sans fin. */
  isBackupRunning: () => boolean;
  freeBytes?: (folder: string) => Promise<number>;
  waitMs?: number;
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

function patchFor(book: BookRecord, { authors, series, language, add_tags: add = [], remove_tags: remove = [] }: BulkChanges): BookPatch {
  return {
    ...(authors ? { authors } : {}),
    ...(series !== undefined ? { series } : {}),
    ...(language !== undefined ? { language } : {}),
    ...(add.length + remove.length > 0 ? { tags: changeTags(book.tags ?? [], add, remove) } : {}),
  };
}

/**
 * Correction de plusieurs livres, en tâche de fond : un livre après l'autre, chacun comme une correction faite à la main
 * (`editBook`), droits compris. Chacun est terminé, et enregistré, avant le suivant : on peut arrêter ou tuer le serveur à tout
 * moment, et reprendre. Un livre que l'on ne peut pas modifier reste intact et figure au bilan.
 */
export class BulkEditor {
  private readonly freeBytes: (folder: string) => Promise<number>;
  private readonly abort = new AbortController();
  private worker: Promise<void> | null = null;
  private waiting = false;

  constructor(private readonly deps: BulkEditorDeps) {
    this.freeBytes = deps.freeBytes ?? readFreeBytes;
    // Pas de reprise d'office : si un livre a fait tomber le serveur, il le ferait tomber sans fin.
    deps.repo.suspend('interrupted', nowSeconds());
  }

  /** `waiting` : en pause, le temps d'une sauvegarde du serveur. */
  overview(userId: number): (BulkEditOverview & { waiting: boolean }) | null {
    const found = this.deps.repo.overview(userId);
    return found && { ...found, waiting: this.waiting && found.state === 'running' };
  }

  start(userId: number, ids: readonly number[], changes: BulkChanges): void {
    if (!this.deps.repo.create(userId, ids, changes, nowSeconds())) throw new HttpError(409, 'bulkEdit.pending');
    this.wake();
  }

  resume(userId: number): void {
    if (this.deps.repo.state(userId) === null) throw new HttpError(404, 'bulkEdit.none');
    this.deps.repo.resume(userId, nowSeconds());
    this.wake();
  }

  /** S'arrête après le livre en cours. */
  stop(userId: number): void {
    this.deps.repo.stop(userId, nowSeconds());
  }

  /** Oublie la correction ; les livres déjà corrigés le restent. */
  forget(userId: number): void {
    this.deps.repo.remove(userId);
  }

  /** Arrêt du serveur : le reste pourra être repris. */
  async shutdown(): Promise<void> {
    this.abort.abort();
    await this.worker;
  }

  private wake(): void {
    if (this.worker || this.abort.signal.aborted) return;
    this.worker = this.work()
      .catch((error: unknown) => {
        console.error('[corrections] Arrêtées :', error instanceof NoSpaceError ? 'place insuffisante sur le disque' : error);
        this.deps.repo.suspend(isFull(error) ? 'space' : 'error', nowSeconds());
      })
      // Base inaccessible : au prochain démarrage, la correction sera dite interrompue.
      .catch((error: unknown) => console.error('[corrections]', error))
      .finally(() => {
        this.worker = null;
      });
  }

  private async work(): Promise<void> {
    const { repo } = this.deps;
    while (await this.mayContinue()) {
      const step = repo.next(nowSeconds());
      if (!step) return;
      repo.note(step, await this.edit(step));
    }
    repo.suspend('interrupted', nowSeconds());
  }

  private async mayContinue(): Promise<boolean> {
    try {
      while (this.deps.isBackupRunning() && !this.abort.signal.aborted) {
        this.waiting = true;
        await sleep(this.deps.waitMs ?? WAIT_MS);
      }
    } finally {
      this.waiting = false;
    }
    return !this.abort.signal.aborted;
  }

  private async edit({ user_id: userId, entry_id: id, changes }: BulkEditStep): Promise<BulkEditReason | 'done'> {
    const { epub } = this.deps;
    try {
      const { format, file_size: size } = epub.books.requireEditable(userId, id);
      // Un EPUB est recopié ; un CBZ, prolongé de quelques kilo-octets.
      if ((await this.freeBytes(epub.tmpDir)) < (format === 'cbz' ? 0 : size) + MARGIN_BYTES) throw new NoSpaceError();
      const updated = await editBook(epub, userId, id, (book) => patchFor(book, changes));
      return updated.details_in_file ? 'done' : 'databaseOnly';
    } catch (error) {
      if (isFull(error)) throw error;
      // Supprimé, ou devenu invisible, entre-temps : il n'y a plus rien à faire.
      if (error instanceof HttpError && error.status === 404) return 'done';
      if (error instanceof HttpError && error.status === 403) return 'forbidden';
      if (error instanceof HttpError && error.status === 422) return 'damaged';
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      console.error(`[corrections] Livre ${id} laissé intact :`, error);
      return 'error';
    }
  }
}
