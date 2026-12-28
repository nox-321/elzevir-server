import { setTimeout as sleep } from 'node:timers/promises';
import { markCbz } from '../cbz/edit.js';
import { serializeBook } from '../epub/edit.js';
import { markEpub } from '../epub/mark.js';
import { settleEpubWrite } from '../epub/replace.js';
import type { EpubContext } from '../epub/types.js';
import { HttpError } from '../lib/errors.js';
import type { MarkingCounts, MarkingIssue, MarkingReason, MarkingRepo, MarkingRun, MarkingState } from '../repos/marking.js';
import { MARGIN_BYTES, freeBytes as readFreeBytes } from '../server-backup/space.js';

const MAX_ISSUES = 200;
const WAIT_MS = 1_000;

export interface MarkingOverview extends MarkingCounts {
  run: MarkingRun | null;
  /** En pause, le temps d'une sauvegarde du serveur. */
  waiting: boolean;
  issues: MarkingIssue[];
}

export interface LibraryMarkingDeps {
  epub: EpubContext;
  repo: MarkingRepo;
  /** Une sauvegarde du serveur est en cours : des livres qui changent l'obligeraient à les recopier sans fin. */
  isBackupRunning: () => boolean;
  freeBytes?: (folder: string) => Promise<number>;
  waitMs?: number;
}

class NoSpaceError extends Error {}

const isFull = (error: unknown): boolean =>
  error instanceof NoSpaceError || ['ENOSPC', 'EDQUOT', 'SQLITE_FULL'].includes((error as NodeJS.ErrnoException).code ?? '');

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/**
 * « Marquer la bibliothèque » : écrit l'identifiant de chaque livre dans son fichier, un livre après l'autre. Chacun est
 * terminé, et enregistré, avant le suivant : on peut arrêter ou tuer le serveur à tout moment, et reprendre. Un livre que l'on ne
 * peut pas modifier sans risque reste intact et figure au bilan.
 */
export class LibraryMarking {
  private readonly freeBytes: (folder: string) => Promise<number>;
  private readonly abort = new AbortController();
  private current: Promise<void> | null = null;
  private stopRequested = false;
  private waiting = false;

  constructor(private readonly deps: LibraryMarkingDeps) {
    this.freeBytes = deps.freeBytes ?? readFreeBytes;
    // Pas de reprise d'office : si un livre a fait tomber le serveur, il le ferait tomber sans fin.
    if (deps.repo.run()?.state === 'running') deps.repo.finish('interrupted', nowSeconds());
  }

  overview(userId: number): MarkingOverview {
    const { repo } = this.deps;
    return { run: repo.run(), waiting: this.waiting, ...repo.counts(), issues: repo.issues(userId, MAX_ISSUES) };
  }

  /** Lance le marquage, ou le reprend où il en était. */
  start(): void {
    if (this.current) throw new HttpError(409, 'marking.running');
    if (this.abort.signal.aborted) return;
    const { repo } = this.deps;
    repo.begin(nowSeconds(), (repo.run()?.state ?? 'done') === 'done');
    this.stopRequested = false;
    this.current = this.work().finally(() => {
      this.current = null;
    });
  }

  /** S'arrête après le livre en cours. */
  async stop(): Promise<void> {
    this.stopRequested = true;
    await this.current;
  }

  /** Arrêt du serveur : le marquage pourra être repris. */
  async shutdown(): Promise<void> {
    this.abort.abort();
    await this.current;
  }

  private async work(): Promise<void> {
    let state: MarkingState;
    try {
      state = await this.markAll();
    } catch (error) {
      state = isFull(error) ? 'space' : 'error';
      console.error('[marquage] Arrêté :', error instanceof NoSpaceError ? 'place insuffisante sur le disque' : error);
    }
    try {
      this.deps.repo.finish(state, nowSeconds());
      const { marked, unmodifiable, failed } = this.deps.repo.counts();
      process.stdout.write(`[marquage] ${state} : ${marked} livre(s) marqué(s), ${unmodifiable} non modifiable(s), ${failed} en échec.\n`);
    } catch (error) {
      // Base inaccessible : au prochain démarrage, le marquage sera dit interrompu.
      console.error('[marquage]', error);
    }
  }

  private async markAll(): Promise<MarkingState> {
    const { repo } = this.deps;
    for (let last = 0; ; ) {
      if (!(await this.mayContinue())) return this.stopRequested ? 'stopped' : 'interrupted';
      const bookId = repo.next(last);
      if (bookId === null) return 'done';
      last = bookId;
      const reason = await this.mark(bookId);
      if (reason) repo.note(bookId, reason);
    }
  }

  private async mayContinue(): Promise<boolean> {
    const stopped = (): boolean => this.stopRequested || this.abort.signal.aborted;
    try {
      while (this.deps.isBackupRunning() && !stopped()) {
        this.waiting = true;
        await sleep(this.deps.waitMs ?? WAIT_MS);
      }
    } finally {
      this.waiting = false;
    }
    return !stopped();
  }

  /** Raison de laisser le livre intact, ou `null` s'il est marqué, ou supprimé entre-temps. */
  private mark(bookId: number): Promise<MarkingReason | null> {
    const { epub, repo } = this.deps;
    return serializeBook({ book_id: bookId }, async () => {
      try {
        await settleEpubWrite(epub, bookId);
        const book = repo.find(bookId);
        if (!book) return null;
        // Un EPUB est recopié ; un CBZ, prolongé de quelques kilo-octets.
        const needed = (book.format === 'cbz' ? 0 : book.file_size) + MARGIN_BYTES;
        if ((await this.freeBytes(epub.tmpDir)) < needed) throw new NoSpaceError();
        const outcome = book.format === 'cbz' ? await markCbz(epub, book) : await markEpub(epub, book);
        return outcome === 'marked' ? null : outcome;
      } catch (error) {
        if (isFull(error)) throw error;
        if (error instanceof HttpError && error.status === 404) return null;
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
        console.error(`[marquage] Livre ${bookId} laissé intact :`, error);
        return 'error';
      }
    });
  }
}
