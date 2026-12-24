import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { INITIAL_MIGRATIONS, openDatabase, type Db } from '../src/db.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../src/migrations', import.meta.url));

function appliedMigrations(db: Db): string[] {
  return db.prepare<[], { name: string }>('SELECT name FROM schema_migrations ORDER BY name').all().map((row) => row.name);
}

describe('Runner de migrations SQLite', () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'elzevir-mig-'));
    tempDirs.push(dir);
    return dir;
  }

  const makeTempDbPath = (): string => path.join(makeTempDir(), 'elzevir.db');

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('les migrations ajoutées à 001 sont numérotées à partir de 015', () => {
    const added = readdirSync(MIGRATIONS_DIR).filter((name) => name !== '001_init.sql');
    for (const name of added) {
      expect(name).toMatch(/^\d{3}_\w+\.sql$/);
      expect(Number(name.slice(0, 3))).toBeGreaterThanOrEqual(15);
    }
  });

  it('base neuve (:memory:) → schéma complet, les quatorze migrations initiales inscrites', () => {
    const db = openDatabase(':memory:');
    try {
      const columns = db.prepare<[], { name: string; dflt_value: string | null }>('PRAGMA table_info(library_entries)').all();
      const syncCol = columns.find((col) => col.name === 'sync_enabled');
      expect(syncCol).toBeDefined();
      expect(syncCol?.dflt_value).toBe('0');

      expect(INITIAL_MIGRATIONS).toHaveLength(14);
      expect(appliedMigrations(db)).toEqual(expect.arrayContaining([...INITIAL_MIGRATIONS]));

      const index = db
        .prepare<[string], { name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
        .get('idx_entries_book');
      expect(index?.name).toBe('idx_entries_book');
    } finally {
      db.close();
    }
  });

  it.each([
    ['sans schema_migrations (avant le runner)', null],
    ['arrêtée à 001', 1],
    ['arrêtée à 013', 13],
  ])('base %s → refusée, sans être modifiée', (_label, count) => {
    const dbPath = makeTempDbPath();
    const old = new Database(dbPath);
    old.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT); INSERT INTO users (username) VALUES ('alice');");
    if (count !== null) {
      old.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY)');
      for (const name of INITIAL_MIGRATIONS.slice(0, count)) old.prepare('INSERT INTO schema_migrations VALUES (?)').run(name);
    }
    old.close();
    const before = readFileSync(dbPath);

    expect(() => openDatabase(dbPath)).toThrow(/trop ancienne.*014_removal_adder\.sql/);

    expect(readFileSync(dbPath).equals(before)).toBe(true);
    expect(readdirSync(path.dirname(dbPath))).toEqual(['elzevir.db']);
  });

  it('double appel openDatabase() → idempotent, aucune erreur, aucun doublon, ne rejoue rien', () => {
    const dbPath = makeTempDbPath();

    const first = openDatabase(dbPath);
    let migrations: string[];
    try {
      migrations = appliedMigrations(first);
      const userId = Number(
        first
          .prepare("INSERT INTO users (username, password_hash, sync_key_md5, role) VALUES ('bob', 'hash', 'md5', 'member')")
          .run().lastInsertRowid,
      );
      const bookId = Number(
        first
          .prepare(
            `INSERT INTO books (title, sort_title, authors_json, file_path, file_hash_md5, file_size)
             VALUES ('Nouveau Livre', 'Nouveau Livre', '[]', 'nouveau.epub', 'def456', 1200)`,
          )
          .run().lastInsertRowid,
      );
      first.prepare('INSERT INTO library_entries (user_id, book_id) VALUES (?, ?)').run(userId, bookId);
    } finally {
      first.close();
    }

    const second = openDatabase(dbPath);
    try {
      expect(appliedMigrations(second)).toEqual(migrations);
      const book = second.prepare<[], { sync_enabled: number }>('SELECT sync_enabled FROM library_entries').get();
      expect(book?.sync_enabled).toBe(0);
    } finally {
      second.close();
    }
    expect(readdirSync(path.dirname(dbPath))).toEqual(['elzevir.db']);
  });

  it('migration suivante (015) → base copiée puis migrée ; en échec, la base reste telle quelle', () => {
    const dbPath = makeTempDbPath();
    const migrationsDir = makeTempDir();
    copyFileSync(path.join(MIGRATIONS_DIR, '001_init.sql'), path.join(migrationsDir, '001_init.sql'));
    const base = openDatabase(dbPath, migrationsDir);
    base.prepare("INSERT INTO users (username, password_hash, sync_key_md5) VALUES ('alice', 'hash', 'md5')").run();
    base.close();

    const next = path.join(migrationsDir, '015_essai.sql');
    writeFileSync(next, 'CREATE TABLE essai (id INTEGER); INSERT INTO absente VALUES (1);');
    expect(() => openDatabase(dbPath, migrationsDir)).toThrow(/absente/);
    writeFileSync(next, 'CREATE TABLE essai (id INTEGER);');

    const migrated = openDatabase(dbPath, migrationsDir);
    try {
      expect(appliedMigrations(migrated)).toEqual([...INITIAL_MIGRATIONS, '015_essai.sql']);
      expect(migrated.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
    } finally {
      migrated.close();
    }

    const copyPath = path.join(path.dirname(dbPath), 'elzevir.avant-015.db');
    expect(existsSync(copyPath)).toBe(true);
    const copy = new Database(copyPath, { readonly: true });
    try {
      expect(appliedMigrations(copy)).toEqual([...INITIAL_MIGRATIONS]);
      expect(copy.prepare('SELECT username FROM users').all()).toEqual([{ username: 'alice' }]);
    } finally {
      copy.close();
    }
  });
});
