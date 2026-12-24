import { chmod, lstat, mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Deposit } from '../epub/deposit.js';
import { ENTRY_NAME } from './manifest.js';

/** Interface offerte à un module, version 1 (`docs/MODULES.md`). Tout changement incompatible demande une nouvelle version. */
export interface ModuleContext {
  addBook(book: { path: string; name: string }): Promise<Deposit>;
  every(minutes: number, task: () => unknown): void;
  readonly settings: Readonly<Record<string, string>>;
  readonly tmpDir: string;
  readonly dataDir: string;
  log(message: unknown): void;
}

interface ModuleCode {
  start(context: ModuleContext): unknown;
  stop?(): unknown;
}

export interface InstanceHost {
  /** Dossier de cette installation, qui contient `index.js`. */
  codeDir: string;
  tmpDir: string;
  dataDir: string;
  settings: Record<string, string>;
  deposit(book: { path: string; name: string }): Promise<Deposit>;
  log(message: string): void;
  onTask(error: unknown): void;
  /** Le code du module commence, ou finit, de travailler. */
  onBusy(busy: boolean): void;
}

export interface InstanceTimings {
  minuteMs: number;
  startMs: number;
  stopMs: number;
}

const MIN_PERIOD_MINUTES = 5;
/** Au-delà, `setInterval` déborde. */
const MAX_PERIOD_MINUTES = 24 * 24 * 60;

function isInside(folder: string, file: string): boolean {
  const relative = path.relative(folder, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Attend `work`, au plus `ms` ; `false` si le délai est dépassé. Une erreur de `work` est transmise. */
async function settlesWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Module en marche. Une fois arrêté, son contexte ne permet plus rien : un démarrage crée une nouvelle instance. */
export class ModuleInstance {
  private active = true;
  private started = false;
  private busy = 0;
  private code: ModuleCode | null = null;
  private readonly tasks: Array<() => void> = [];
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly running = new Set<Promise<unknown>>();

  constructor(
    private readonly host: InstanceHost,
    private readonly timings: InstanceTimings,
  ) {}

  /** Charge et démarre le module. En cas d'échec ou de retard, l'instance est arrêtée et l'erreur transmise. */
  async start(): Promise<void> {
    const { tmpDir, dataDir, codeDir } = this.host;
    await rm(tmpDir, { recursive: true, force: true });
    await mkdir(tmpDir, { recursive: true });
    await mkdir(dataDir, { recursive: true });
    this.enter();
    try {
      const launch = async (): Promise<void> => {
        const loaded = (await import(pathToFileURL(path.join(codeDir, ENTRY_NAME)).href)) as { default?: Partial<ModuleCode> };
        const code = loaded.default;
        if (typeof code?.start !== 'function') throw new Error('index.js : « export default { start(ctx) { … } } » attendu.');
        if (!this.active) return;
        this.code = code as ModuleCode;
        await code.start(this.createContext());
      };
      if (!(await settlesWithin(launch(), this.timings.startMs))) {
        throw new Error(`start() n'a pas abouti en ${this.timings.startMs / 1000} s.`);
      }
    } catch (error) {
      this.halt();
      throw error;
    } finally {
      this.leave();
    }
    this.started = true;
    for (const schedule of this.tasks) schedule();
  }

  /** Arrête les tâches et laisse un délai à celle qui est en cours. Ne lève pas d'erreur. */
  async stop(): Promise<void> {
    this.halt();
    const { code } = this;
    const { stopMs } = this.timings;
    try {
      if (code?.stop) await settlesWithin(Promise.resolve(code.stop()), stopMs);
    } catch (error) {
      this.host.log(`stop() : ${String(error)}`);
    }
    await settlesWithin(Promise.allSettled([...this.running]), stopMs);
  }

  private halt(): void {
    this.active = false;
    for (const timer of this.timers) clearInterval(timer);
  }

  private enter(): void {
    this.busy += 1;
    if (this.busy === 1) this.host.onBusy(true);
  }

  private leave(): void {
    this.busy -= 1;
    if (this.busy === 0) this.host.onBusy(false);
  }

  private track<Result>(work: Promise<Result>): Promise<Result> {
    this.running.add(work);
    const forget = (): void => void this.running.delete(work);
    work.then(forget, forget);
    return work;
  }

  private createContext(): ModuleContext {
    const { settings, tmpDir, dataDir, log } = this.host;
    return Object.freeze<ModuleContext>({
      addBook: (book) => this.track(this.addBook(book)),
      every: (minutes, task) => this.every(minutes, task),
      settings: Object.freeze({ ...settings }),
      tmpDir,
      dataDir,
      log: (message) => log(String(message)),
    });
  }

  private every(minutes: number, task: () => unknown): void {
    if (typeof minutes !== 'number' || Number.isNaN(minutes)) throw new TypeError('ctx.every(minutes, fn) : nombre attendu.');
    if (typeof task !== 'function') throw new TypeError('ctx.every(minutes, fn) : fonction attendue.');
    const period = Math.min(Math.max(minutes, MIN_PERIOD_MINUTES), MAX_PERIOD_MINUTES) * this.timings.minuteMs;
    let running = false;
    const run = async (): Promise<void> => {
      if (running || !this.active) return;
      running = true;
      this.enter();
      try {
        await task();
        this.host.onTask(null);
      } catch (error) {
        this.host.onTask(error ?? new Error('erreur inconnue'));
      } finally {
        running = false;
        this.leave();
      }
    };
    const schedule = (): void => {
      if (!this.active) return;
      const launch = (): void => void this.track(run());
      // Première exécution aussitôt, mais hors de l'appel en cours : une tâche sans attente ne bloque pas `start`.
      setImmediate(launch);
      const timer = setInterval(launch, period);
      timer.unref();
      this.timers.push(timer);
    };
    if (this.started) schedule();
    else this.tasks.push(schedule);
  }

  /**
   * Le fichier est supprimé par l'import : seul un fichier ordinaire de `tmpDir` est accepté, pour qu'un original désigné
   * par erreur, directement ou par un lien, ne soit jamais touché.
   */
  private async addBook(book: { path: string; name: string }): Promise<Deposit> {
    if (typeof book?.path !== 'string' || typeof book.name !== 'string') {
      throw new TypeError('ctx.addBook({ path, name }) : deux textes attendus.');
    }
    const name = path.basename(book.name.replaceAll('\\', '/'));
    const requested = path.resolve(this.host.tmpDir, book.path);
    const file = path.join(await realpath(path.dirname(requested)), path.basename(requested));
    if (!isInside(await realpath(this.host.tmpDir), file)) {
      throw new Error('ctx.addBook : le fichier doit être une copie placée dans ctx.tmpDir (il est supprimé après l’import).');
    }
    const info = await lstat(file);
    if (!info.isFile() || info.nlink > 1) throw new Error('ctx.addBook : fichier ordinaire attendu, pas un lien.');
    if (!this.active) throw new Error('Module arrêté.');
    // La copie d'un fichier en lecture seule l'est aussi, et un CBZ est corrigé sur place.
    await chmod(file, 0o644);
    return this.host.deposit({ path: file, name });
  }
}
