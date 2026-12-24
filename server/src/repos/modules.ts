import type { Db } from '../db.js';
import type { ModuleManifest } from '../modules/manifest.js';

/** `busy` : code du module en cours ; `recent` : démarré depuis peu. Relevé au démarrage qui suit un arrêt brutal. */
export type ModuleGuard = 'busy' | 'recent';
export type ModuleProblem = 'crashed' | 'start_failed' | 'incomplete';
export type ModuleLogCode = 'started' | 'stopped' | 'task_failed' | 'request_failed' | ModuleProblem;

/** Entrée du module dans le menu. `label` vide : le nom du module. */
export interface ModuleMenu {
  shown: boolean;
  label: string;
}

export interface ModuleRecord {
  id: string;
  folder: string;
  manifest: ModuleManifest;
  settings: Record<string, string>;
  user_id: number | null;
  enabled: boolean;
  guard: ModuleGuard | null;
  problem: ModuleProblem | null;
  problem_detail: string | null;
  last_run_at: number | null;
  last_run_ok: boolean | null;
  installed_at: number;
  menu: ModuleMenu;
}

export interface ModuleLogEntry {
  id: number;
  logged_at: number;
  code: ModuleLogCode | null;
  message: string;
}

type ModuleRow = Omit<ModuleRecord, 'manifest' | 'settings' | 'enabled' | 'last_run_ok' | 'menu'> & {
  manifest_json: string;
  settings_json: string;
  enabled: number;
  last_run_ok: number | null;
  menu_shown: number;
  menu_label: string;
};

const MAX_LOG_ENTRIES = 200;

function toRecord(source: ModuleRow): ModuleRecord {
  const { manifest_json: manifest, settings_json: settings, enabled, last_run_ok: ok, menu_shown: shown, menu_label: label, ...row } = source;
  return {
    ...row,
    // Un module installé avant la version 1.4.0 n'a pas `api` : c'était toujours 1.
    manifest: { api: 1, ...(JSON.parse(manifest) as Omit<ModuleManifest, 'api'>) },
    settings: JSON.parse(settings) as Record<string, string>,
    enabled: enabled === 1,
    last_run_ok: ok === null ? null : ok === 1,
    menu: { shown: shown === 1, label },
  };
}

export class ModulesRepo {
  constructor(private readonly db: Db) {}

  list(): ModuleRecord[] {
    return this.db.prepare<[], ModuleRow>('SELECT * FROM modules ORDER BY id').all().map(toRecord);
  }

  find(id: string): ModuleRecord | undefined {
    const row = this.db.prepare<[string], ModuleRow>('SELECT * FROM modules WHERE id = ?').get(id);
    return row && toRecord(row);
  }

  /** Nouveau module, désactivé, ou nouvelle version : réglages encore prévus, destinataire, état et entrée du menu sont gardés. */
  save(manifest: ModuleManifest, folder: string, userId: number): void {
    const run = this.db.transaction((): void => {
      const kept = Object.entries(this.find(manifest.id)?.settings ?? {}).filter(([key]) =>
        manifest.settings.some((setting) => setting.key === key),
      );
      this.db
        .prepare(
          `INSERT INTO modules (id, folder, manifest_json, settings_json, user_id) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE
             SET folder = excluded.folder, manifest_json = excluded.manifest_json, settings_json = excluded.settings_json,
                 installed_at = excluded.installed_at, guard = NULL, problem = NULL, problem_detail = NULL`,
        )
        .run(manifest.id, folder, JSON.stringify(manifest), JSON.stringify(Object.fromEntries(kept)), userId);
    });
    run.immediate();
  }

  configure(id: string, change: Pick<ModuleRecord, 'enabled' | 'user_id' | 'settings' | 'menu'>): void {
    const { enabled, user_id: userId, settings, menu } = change;
    this.db
      .prepare('UPDATE modules SET enabled = ?, user_id = ?, settings_json = ?, menu_shown = ?, menu_label = ? WHERE id = ?')
      .run(enabled ? 1 : 0, userId, JSON.stringify(settings), menu.shown ? 1 : 0, menu.label, id);
  }

  setGuard(id: string, guard: ModuleGuard | null): void {
    this.db.prepare('UPDATE modules SET guard = ? WHERE id = ?').run(guard, id);
  }

  clearGuards(): void {
    this.db.prepare('UPDATE modules SET guard = NULL').run();
  }

  setProblem(id: string, problem: ModuleProblem | null, detail: string | null = null): void {
    this.db.prepare('UPDATE modules SET problem = ?, problem_detail = ? WHERE id = ?').run(problem, detail, id);
  }

  /** Désactive un module qui a arrêté le serveur. */
  disableCrashed(id: string, detail: string | null): void {
    this.db.prepare("UPDATE modules SET enabled = 0, guard = NULL, problem = 'crashed', problem_detail = ? WHERE id = ?").run(detail, id);
  }

  recordRun(id: string, ok: boolean): void {
    this.db
      .prepare("UPDATE modules SET last_run_at = CAST(strftime('%s', 'now') AS INTEGER), last_run_ok = ? WHERE id = ?")
      .run(ok ? 1 : 0, id);
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM modules WHERE id = ?').run(id);
  }

  /** Sans effet si le module vient d'être désinstallé. */
  addLog(id: string, code: ModuleLogCode | null, message: string): void {
    const run = this.db.transaction((): void => {
      this.db
        .prepare('INSERT INTO module_logs (module_id, code, message) SELECT id, ?, ? FROM modules WHERE id = ?')
        .run(code, message, id);
      this.db
        .prepare(
          `DELETE FROM module_logs WHERE module_id = ? AND id <= (
             SELECT id FROM module_logs WHERE module_id = ? ORDER BY id DESC LIMIT 1 OFFSET ${MAX_LOG_ENTRIES})`,
        )
        .run(id, id);
    });
    run.immediate();
  }

  /** Le plus récent d'abord. */
  listLog(id: string): ModuleLogEntry[] {
    return this.db
      .prepare<[string], ModuleLogEntry>('SELECT id, logged_at, code, message FROM module_logs WHERE module_id = ? ORDER BY id DESC')
      .all(id);
  }
}
