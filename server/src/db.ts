import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { foldText } from './lib/fold.js';

export type Db = Database.Database;

const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations', import.meta.url));
const INIT_MIGRATION_NAME = '001_init.sql';

/**
 * Migrations réunies dans `001_init.sql`. Leurs noms restent inscrits dans toute base, neuve ou existante : une base qui les
 * a toutes reçues une par une démarre sans rien rejouer. Les migrations suivantes sont donc numérotées à partir de 015.
 */
export const INITIAL_MIGRATIONS: readonly string[] = [
  INIT_MIGRATION_NAME,
  '002_sync_flag.sql',
  '003_kosync.sql',
  '004_sent_at.sql',
  '005_web_progress.sql',
  '006_device_backups.sql',
  '007_user_language.sql',
  '008_user_formats.sql',
  '009_temporary_password.sql',
  '010_library_entries.sql',
  '011_device_inventories.sql',
  '012_uploaded_files.sql',
  '013_devices.sql',
  '014_removal_adder.sql',
];

function hasTable(db: Db, name: string): boolean {
  const row = db
    .prepare<[string], { present: number }>(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(name);
  return row !== undefined;
}

export function listMigrationFiles(migrationsDir = MIGRATIONS_DIR): string[] {
  return readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function getAppliedMigrations(db: Db): Set<string> {
  const rows = db.prepare<[], { name: string }>('SELECT name FROM schema_migrations').all();
  return new Set(rows.map((row) => row.name));
}

/**
 * Migrations à appliquer. Une base qui n'a pas reçu toutes les migrations initiales ne peut plus être mise à jour : ses
 * étapes n'existent plus. Elle est refusée.
 */
function listPendingMigrations(db: Db, migrationsDir: string): string[] {
  const isEmpty = db.prepare('SELECT 1 FROM sqlite_master').get() === undefined;
  if (isEmpty) return listMigrationFiles(migrationsDir);
  const applied = hasTable(db, 'schema_migrations') ? getAppliedMigrations(db) : new Set<string>();
  const missing = INITIAL_MIGRATIONS.filter((name) => !applied.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Base « ${db.name} » trop ancienne ou étrangère à Elzevir : migrations absentes : ${missing.join(', ')}. ` +
        "Cette version ne sait pas la mettre à jour ; la base n'a pas été modifiée. Voir docs/DEPLOY.md, § 9.",
    );
  }
  return listMigrationFiles(migrationsDir).filter((name) => !applied.has(name));
}

/** Copie faite avant la migration `name` (`015_x.sql` → `elzevir.avant-015.db`), à côté de la base. */
function backupPath(databasePath: string, name: string): string {
  const { dir, name: base, ext } = path.parse(databasePath);
  return path.join(dir, `${base}.avant-${name.split('_')[0]}${ext}`);
}

/**
 * Copie cohérente de la base, journal WAL compris, dans un seul fichier. Elle remplace une copie du même nom : la base
 * n'ayant pas encore été migrée, la nouvelle est au moins aussi récente, et des démarrages en échec n'en accumulent pas.
 */
function backupDatabase(db: Db, destination: string): void {
  const temp = `${destination}.part`;
  rmSync(temp, { force: true });
  try {
    db.prepare('VACUUM INTO ?').run(temp);
    const file = openSync(temp, 'r+');
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temp, destination);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Applique toutes les migrations en attente dans une seule transaction : au moindre échec, la base reste telle quelle. */
function runMigrations(db: Db, migrationsDir: string, databasePath: string): void {
  const [first] = listPendingMigrations(db, migrationsDir);
  if (first === undefined) return;
  if (hasTable(db, 'users')) {
    const copy = backupPath(databasePath, first);
    backupDatabase(db, copy);
    process.stdout.write(`[base] Copie avant migration : ${copy}\n`);
  }

  const migrate = db.transaction((): void => {
    // Relu sous verrou : un autre processus a pu migrer entre-temps.
    const pending = listPendingMigrations(db, migrationsDir);
    db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))",
    );
    const insertMigration = db.prepare<[string]>('INSERT INTO schema_migrations (name) VALUES (?)');
    for (const name of pending) {
      db.exec(readFileSync(path.join(migrationsDir, name), 'utf8'));
      for (const applied of name === INIT_MIGRATION_NAME ? INITIAL_MIGRATIONS : [name]) insertMigration.run(applied);
    }
  });
  migrate.immediate();
}

/**
 * Ouvre la base SQLite (WAL, clés étrangères actives) et applique les migrations SQL en attente, après avoir copié une
 * base existante. `:memory:` et un autre dossier de migrations sont acceptés (tests).
 */
export function openDatabase(databasePath: string, migrationsDir = MIGRATIONS_DIR): Db {
  if (databasePath !== ':memory:') mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new Database(databasePath);
  try {
    listPendingMigrations(db, migrationsDir); // Avant toute écriture, passage en WAL compris : refuse une base trop ancienne.
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.function('fold', { deterministic: true }, (value: unknown) => (typeof value === 'string' ? foldText(value) : ''));
    runMigrations(db, migrationsDir, databasePath);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}
