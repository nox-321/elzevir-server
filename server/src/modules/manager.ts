import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config.js';
import type { Deposit, DepositInput } from '../epub/deposit.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import type { ModuleLogCode, ModuleLogEntry, ModuleMenu, ModuleProblem, ModuleRecord, ModulesRepo } from '../repos/modules.js';
import type { UsersRepo } from '../repos/users.js';
import { extractModule } from './archive.js';
import { ModuleInstance, type InstanceTimings } from './instance.js';
import type { ModuleSetting } from './manifest.js';
import type { ModuleRequest } from './router.js';

/** Un module tel que l'administrateur le voit. Un secret n'y est jamais : seulement s'il est renseigné. */
export interface ModuleView {
  id: string;
  name: string;
  version: string;
  state: 'running' | 'failed' | 'disabled';
  problem: { code: ModuleProblem; detail: string | null } | null;
  user_id: number | null;
  settings: Array<ModuleSetting & { value: string | null; is_set: boolean }>;
  last_run: { at: number; ok: boolean } | null;
  installed_at: number;
  /** Panneau du module, s'il en a un. */
  ui: { title: string } | null;
  menu: ModuleMenu;
}

export interface ModuleChange {
  enabled?: boolean | undefined;
  user_id?: number | undefined;
  /** Réglages à changer ; ceux qui manquent ne changent pas. Un texte vide efface la valeur. */
  settings?: Record<string, string> | undefined;
  menu?: { shown?: boolean | undefined; label?: string | undefined } | undefined;
}

export interface ModuleTimings extends InstanceTimings {
  /** Durée pendant laquelle un arrêt brutal est attribué à un module qui vient de démarrer. */
  probationMs: number;
}

const DEFAULT_TIMINGS: ModuleTimings = { minuteMs: 60_000, startMs: 15_000, stopMs: 5_000, getMs: 30_000, postMs: 5 * 60_000, probationMs: 60_000 };

const STAGING_PREFIX = '.install-';
const CODE_PREFIX = 'code-';
const MAX_LOG_LENGTH = 1_000;
/** Un secret plus court ferait masquer des bouts de mots ordinaires. */
const MIN_MASKED_LENGTH = 4;

export interface ModuleManagerDeps {
  config: Pick<Config, 'modulesDir' | 'modulesEnabled'>;
  repo: ModulesRepo;
  users: UsersRepo;
  deposit: (book: DepositInput) => Promise<Deposit>;
  timings?: Partial<ModuleTimings>;
}

function missingSettings({ manifest, settings }: Pick<ModuleRecord, 'manifest' | 'settings'>): ModuleSetting[] {
  return manifest.settings.filter(({ key, required }) => required && !settings[key]);
}

/**
 * Modules installés : du code exécuté dans le processus du serveur, avec tous ses droits. Rien n'est lu ni écrit sans
 * `MODULES_ENABLED=true`.
 */
export class ModuleManager {
  readonly enabled: boolean;
  private readonly modulesDir: string;
  private readonly repo: ModulesRepo;
  private readonly timings: ModuleTimings;
  private readonly instances = new Map<string, ModuleInstance>();
  /** Fin de la période d'observation de chaque module démarré depuis peu. */
  private readonly probations = new Map<string, NodeJS.Timeout>();
  private queue: Promise<unknown> = Promise.resolve();
  private closing = false;

  constructor(private readonly deps: ModuleManagerDeps) {
    this.enabled = deps.config.modulesEnabled;
    this.modulesDir = deps.config.modulesDir;
    this.repo = deps.repo;
    this.timings = { ...DEFAULT_TIMINGS, ...deps.timings };
  }

  list(): ModuleView[] {
    return this.enabled ? this.repo.list().map((record) => this.toView(record)) : [];
  }

  listLog(id: string): ModuleLogEntry[] {
    this.require(id);
    return this.repo.listLog(id);
  }

  /** Module dont les routes peuvent répondre. */
  runtime(id: string): ModuleInstance {
    if (this.require(id).manifest.api < 2) throw new HttpError(404, 'request.routeNotFound');
    const instance = this.instances.get(id);
    if (!instance?.serving) throw new HttpError(409, 'modules.notRunning');
    return instance;
  }

  /** Page du panneau et son dossier, relatif à `codeDir`. */
  panel(id: string): { codeDir: string; folder: string; page: string } {
    const { manifest, folder } = this.require(id);
    if (!manifest.ui) throw new HttpError(404, 'request.routeNotFound');
    this.runtime(id);
    const { dir, base } = path.posix.parse(manifest.ui.panel);
    return { codeDir: path.join(this.modulesDir, id, folder), folder: dir, page: base };
  }

  /** Démarre les modules activés, sauf ceux qui travaillaient quand le serveur s'est arrêté brutalement. */
  startAll(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    return this.exclusive(async () => {
      this.disableCrashed();
      await this.removeLeftovers();
      for (const { id, enabled } of this.repo.list()) {
        if (enabled && !this.closing) await this.launch(id);
      }
    });
  }

  /** Installe un module, désactivé, ou le met à jour s'il en existe un du même identifiant. Le zip reste à l'appelant. */
  install(zipPath: string, userId: number): Promise<ModuleView & { previous_version: string | null }> {
    this.assertEnabled();
    return this.exclusive(async () => {
      const staging = path.join(this.modulesDir, `${STAGING_PREFIX}${randomUUID()}`);
      try {
        const manifest = await extractModule(zipPath, staging);
        const { id } = manifest;
        const previous = this.repo.find(id);
        const folder = `${CODE_PREFIX}${randomUUID()}`;
        await mkdir(path.join(this.modulesDir, id), { recursive: true });
        await rename(staging, path.join(this.modulesDir, id, folder));
        await this.halt(id);
        this.repo.save(manifest, folder, userId);
        if (previous) await rm(path.join(this.modulesDir, id, previous.folder), { recursive: true, force: true });
        if (previous?.enabled) await this.launch(id);
        return { ...this.view(id), previous_version: previous?.manifest.version ?? null };
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
  }

  /** Change l'état, le destinataire, l'entrée du menu ou les réglages. De nouveaux réglages redémarrent un module activé. */
  configure(id: string, change: ModuleChange): Promise<ModuleView> {
    this.assertEnabled();
    return this.exclusive(async () => {
      const record = this.require(id);
      const next = {
        enabled: change.enabled ?? record.enabled,
        user_id: change.user_id ?? record.user_id,
        manifest: record.manifest,
        settings: { ...record.settings },
        menu: { shown: change.menu?.shown ?? record.menu.shown, label: change.menu?.label ?? record.menu.label },
      };
      for (const [key, value] of Object.entries(change.settings ?? {})) {
        if (!record.manifest.settings.some((setting) => setting.key === key)) throw new HttpError(400, msg('modules.unknownSetting', { key }));
        next.settings[key] = value;
      }
      if (change.user_id !== undefined && !this.deps.users.findById(change.user_id)) throw new HttpError(404, 'account.notFound');
      if (next.enabled) {
        const [missing] = missingSettings(next);
        if (missing) throw new HttpError(400, msg('modules.settingMissing', { label: missing.label }));
        if (next.user_id === null) throw new HttpError(400, 'modules.recipientMissing');
      }
      // Enregistré avant l'arrêt et le démarrage : si le module bloque le serveur, le prochain démarrage en tient compte.
      this.repo.configure(id, next);
      if (!next.enabled) {
        await this.halt(id);
        if (record.enabled) this.repo.setProblem(id, null);
      } else if (!this.instances.has(id) || change.settings !== undefined || change.enabled === true) {
        await this.halt(id);
        await this.launch(id);
      }
      return this.view(id);
    });
  }

  /** Supprime le code et les données du module. Les livres déposés restent. */
  uninstall(id: string): Promise<void> {
    this.assertEnabled();
    return this.exclusive(async () => {
      this.require(id);
      await this.halt(id);
      this.repo.remove(id);
      await rm(path.join(this.modulesDir, id), { recursive: true, force: true });
    });
  }

  /** Arrêt normal du serveur : aucun module ne sera tenu pour fautif. */
  async shutdown(): Promise<void> {
    if (!this.enabled) return;
    this.closing = true;
    this.repo.clearGuards();
    for (const timer of this.probations.values()) clearTimeout(timer);
    await Promise.all([...this.instances.values()].map((instance) => instance.stop()));
    this.instances.clear();
  }

  /** Erreur qui va arrêter le serveur : si elle vient du code d'un module, il est désactivé. */
  blame(error: unknown): void {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    const culprit = this.repo.list().find(({ id, folder }) => this.instances.has(id) && text.includes(folder));
    if (!culprit) return;
    this.repo.clearGuards();
    this.markCrashed(culprit, this.describe(error));
  }

  private exclusive<Result>(task: () => Promise<Result>): Promise<Result> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private assertEnabled(): void {
    if (!this.enabled) throw new HttpError(403, 'modules.disabled');
  }

  private require(id: string): ModuleRecord {
    this.assertEnabled();
    const record = this.repo.find(id);
    if (!record) throw new HttpError(404, 'modules.notFound');
    return record;
  }

  private disableCrashed(): void {
    const suspects = this.repo.list().filter(({ enabled, guard }) => enabled && guard !== null);
    // Un module au travail est plus suspect que ceux qui venaient seulement de démarrer.
    const busy = suspects.filter(({ guard }) => guard === 'busy');
    for (const record of busy.length > 0 ? busy : suspects) this.markCrashed(record, null);
    this.repo.clearGuards();
  }

  private markCrashed(record: ModuleRecord, detail: string | null): void {
    this.repo.disableCrashed(record.id, detail);
    this.log(record, 'crashed', detail ?? '');
  }

  /** Restes d'une installation interrompue. */
  private async removeLeftovers(): Promise<void> {
    if (!existsSync(this.modulesDir)) return;
    for (const name of await readdir(this.modulesDir)) {
      if (name.startsWith(STAGING_PREFIX)) await rm(path.join(this.modulesDir, name), { recursive: true, force: true });
    }
    for (const { id, folder } of this.repo.list()) {
      const home = path.join(this.modulesDir, id);
      if (!existsSync(home)) continue;
      for (const name of await readdir(home)) {
        if (name.startsWith(CODE_PREFIX) && name !== folder) await rm(path.join(home, name), { recursive: true, force: true });
      }
    }
  }

  /** Démarre un module. Un échec est noté, jamais transmis. */
  private async launch(id: string): Promise<void> {
    const record = this.require(id);
    const [missing] = missingSettings(record);
    if (missing) {
      this.repo.setProblem(id, 'incomplete', missing.label);
      this.log(record, 'incomplete', missing.label);
      return;
    }
    const home = path.join(this.modulesDir, id);
    let probation = true;
    const instance = new ModuleInstance(
      {
        codeDir: path.join(home, record.folder),
        tmpDir: path.join(home, 'tmp'),
        dataDir: path.join(home, 'data'),
        settings: Object.fromEntries(record.manifest.settings.map(({ key }) => [key, record.settings[key] ?? ''])),
        hasRoutes: record.manifest.api >= 2,
        deposit: async (book) => {
          const ownerId = this.repo.find(id)?.user_id ?? null;
          if (ownerId === null) throw new HttpError(409, 'modules.recipientMissing');
          return this.deps.deposit({ ...book, ownerId });
        },
        log: (message) => this.log(record, null, message),
        onTask: (error) => {
          if (this.closing) return;
          this.repo.recordRun(id, error === null);
          if (error !== null) this.log(record, 'task_failed', this.describe(error));
        },
        onRequestError: (request, error, late) => this.requestError(record, request, error, late),
        onBusy: (busy) => {
          // Un traitement qui survit à l'arrêt de son instance n'efface pas le témoin de la suivante.
          if (!this.closing && this.instances.get(id) === instance) this.repo.setGuard(id, busy ? 'busy' : probation ? 'recent' : null);
        },
      },
      this.timings,
    );
    this.instances.set(id, instance);
    try {
      await instance.start();
    } catch (error) {
      this.instances.delete(id);
      if (this.closing) return;
      this.repo.setGuard(id, null);
      this.repo.setProblem(id, 'start_failed', this.redact(record, this.describe(error)));
      this.log(record, 'start_failed', this.describe(error));
      return;
    }
    if (this.closing) return;
    this.repo.setProblem(id, null);
    this.log(record, 'started', record.manifest.version);
    const timer = setTimeout(() => {
      probation = false;
      this.probations.delete(id);
      if (this.repo.find(id)?.guard === 'recent') this.repo.setGuard(id, null);
    }, this.timings.probationMs);
    timer.unref();
    this.probations.set(id, timer);
  }

  private async halt(id: string): Promise<void> {
    clearTimeout(this.probations.get(id));
    this.probations.delete(id);
    const instance = this.instances.get(id);
    if (instance) {
      await instance.stop();
      this.instances.delete(id);
      const record = this.repo.find(id);
      if (record) this.log(record, 'stopped', '');
    }
    this.repo.setGuard(id, null);
  }

  /**
   * Erreur d'un gestionnaire. Avec un `status` de 400 à 599, son texte s'adresse à l'utilisateur ; sinon il ne voit qu'un
   * message générique et le journal reçoit la pile. Une erreur tardive, que personne ne verra, est toujours notée.
   */
  private requestError(record: ModuleRecord, { method, path: route }: ModuleRequest, error: unknown, late: boolean): HttpError {
    const status = (error as { status?: unknown } | null | undefined)?.status;
    const expected = typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599;
    if (!expected || late) {
      const detail = !expected && error instanceof Error && error.stack ? error.stack : this.describe(error);
      this.log(record, 'request_failed', `${method} ${route} : ${detail}`);
    }
    if (!expected) return new HttpError(500, 'modules.requestFailed');
    if (error instanceof HttpError) return new HttpError(status, (language) => this.redact(record, error.text(language)));
    const message = this.redact(record, String((error as { message?: unknown }).message ?? ''));
    return new HttpError(status, () => message);
  }

  private describe(error: unknown): string {
    if (!(error instanceof Error)) return String(error);
    return error instanceof HttpError || error.name === 'Error' ? error.message : `${error.name} : ${error.message}`;
  }

  /** Masque les secrets du module, qu'une erreur ou une adresse peut contenir. */
  private redact({ manifest, settings }: ModuleRecord, text: string): string {
    return manifest.settings
      .filter(({ key, type }) => type === 'secret' && (settings[key]?.length ?? 0) >= MIN_MASKED_LENGTH)
      .reduce((masked, { key }) => masked.replaceAll(settings[key] as string, '•••'), text);
  }

  /** Journal du module, dans la base et sur la sortie du serveur. Une ligne par message. */
  private log(record: ModuleRecord, code: ModuleLogCode | null, message: string): void {
    if (this.closing) return;
    const text = this.redact(record, message)
      .replace(/[\0-\x1f\x7f]+/g, ' ')
      .trim()
      .slice(0, MAX_LOG_LENGTH);
    try {
      this.repo.addLog(record.id, code, text);
    } catch (error) {
      console.error(`[module:${record.id}] Journal non enregistré.`, error);
    }
    process.stdout.write(`[module:${record.id}] ${[code, text].filter(Boolean).join(' ')}\n`);
  }

  private view(id: string): ModuleView {
    return this.toView(this.require(id));
  }

  private toView(record: ModuleRecord): ModuleView {
    const { id, manifest, settings, enabled, problem } = record;
    return {
      id,
      name: manifest.name,
      version: manifest.version,
      state: !enabled ? 'disabled' : this.instances.has(id) && problem === null ? 'running' : 'failed',
      problem: problem && { code: problem, detail: record.problem_detail },
      user_id: record.user_id,
      settings: manifest.settings.map((setting) => {
        const value = settings[setting.key] ?? '';
        return { ...setting, value: setting.type === 'secret' ? null : value, is_set: value !== '' };
      }),
      last_run: record.last_run_at === null ? null : { at: record.last_run_at, ok: record.last_run_ok === true },
      installed_at: record.installed_at,
      ui: manifest.ui ? { title: manifest.ui.title } : null,
      menu: record.menu,
    };
  }
}
