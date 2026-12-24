import { chmod, lstat, mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Deposit } from '../epub/deposit.js';
import { HttpError } from '../lib/errors.js';
import { ENTRY_NAME } from './manifest.js';
import { RouteTable, type ModuleRequest, type ModuleRouter, type RouteHandler } from './router.js';

/** Interface offerte à un module, versions 1 et 2 (`docs/MODULES.md`). Tout changement incompatible demande une nouvelle version. */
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
  routes?(router: ModuleRouter, context: ModuleContext): unknown;
  stop?(): unknown;
}

export interface InstanceHost {
  /** Dossier de cette installation, qui contient `index.js`. */
  codeDir: string;
  tmpDir: string;
  dataDir: string;
  settings: Record<string, string>;
  /** Le module peut déclarer des routes (`api: 2`). */
  hasRoutes: boolean;
  deposit(book: { path: string; name: string }): Promise<Deposit>;
  log(message: string): void;
  onTask(error: unknown): void;
  /** Réponse à donner à une requête en erreur, et note au journal ; `late` : le client n'attend plus. */
  onRequestError(request: ModuleRequest, error: unknown, late: boolean): HttpError;
  /** Le code du module commence, ou finit, de travailler. */
  onBusy(busy: boolean): void;
}

export interface InstanceTimings {
  minuteMs: number;
  startMs: number;
  stopMs: number;
  /** Délais de réponse des routes du module. */
  getMs: number;
  postMs: number;
}

/** Secondes conseillées avant de réessayer un POST refusé parce qu'un autre est en cours. */
const RETRY_AFTER_SECONDS = 5;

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
  /** `start()` du module a réussi : `stop()` lui est dû. */
  private launched = false;
  private busy = 0;
  private code: ModuleCode | null = null;
  private readonly tasks: Array<() => void> = [];
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly running = new Set<Promise<unknown>>();
  private readonly routes = new RouteTable();
  /** Un POST est en cours, même si son client a déjà reçu un 504. */
  private posting = false;
  /** Met fin à l'attente de chaque requête en cours. */
  private readonly waiting = new Set<(error: HttpError) => void>();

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
        const context = this.createContext();
        await code.start(context);
        this.launched = true;
        if (!this.host.hasRoutes || code.routes === undefined || !this.active) return;
        await code.routes(this.routes.router, context);
      };
      if (!(await settlesWithin(launch(), this.timings.startMs))) {
        throw new Error(`${this.launched ? 'routes' : 'start'}() n'a pas abouti en ${this.timings.startMs / 1000} s.`);
      }
    } catch (error) {
      // `routes` en échec : ce que `start` a ouvert doit être refermé.
      if (this.launched && this.active) await this.stop();
      else this.halt();
      throw error;
    } finally {
      this.routes.close();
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
    // Une requête sans fin retiendrait sinon son client, et l'arrêt du serveur, jusqu'à son délai.
    for (const abandon of [...this.waiting]) abandon(new HttpError(409, 'modules.notRunning'));
  }

  /** Le module répond aux requêtes : démarré, et pas en cours d'arrêt. */
  get serving(): boolean {
    return this.active && this.started;
  }

  match(method: string, path: string): ReturnType<RouteTable['match']> {
    return this.routes.match(method, path);
  }

  /**
   * Exécute un gestionnaire et retourne sa réponse en JSON, ou `undefined` s'il ne retourne rien. Le délai dépassé
   * n'interrompt pas le traitement : le verrou des POST est tenu jusqu'à sa fin réelle, ou l'arrêt du module.
   */
  handle(handler: RouteHandler, request: ModuleRequest): Promise<string | undefined> {
    if (!this.serving) throw new HttpError(409, 'modules.notRunning');
    const isPost = request.method === 'POST';
    if (isPost && this.posting) throw new HttpError(429, 'modules.busy', { retryAfter: RETRY_AFTER_SECONDS });
    let late = false;
    const answer = async (): Promise<string | undefined> => {
      try {
        const value = await handler(request);
        if (value === undefined) return undefined;
        const json = JSON.stringify(value) as string | undefined;
        if (json === undefined) throw new TypeError('valeur retournée impossible à écrire en JSON.');
        return json;
      } catch (error) {
        throw this.host.onRequestError(request, error, late);
      } finally {
        if (isPost) this.posting = false;
        this.leave();
      }
    };
    this.enter();
    if (isPost) this.posting = true;
    const work = this.track(answer());
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        clearTimeout(timer);
        this.waiting.delete(abandon);
      };
      const abandon = (error: HttpError): void => {
        late = true;
        finish();
        reject(error);
      };
      const timer = setTimeout(() => abandon(new HttpError(504, 'modules.timeout')), isPost ? this.timings.postMs : this.timings.getMs);
      this.waiting.add(abandon);
      work.finally(finish).then(resolve, reject);
    });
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
