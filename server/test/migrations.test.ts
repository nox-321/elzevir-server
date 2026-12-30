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

  it('025 : chaque livre déjà présent reçoit un identifiant propre, et garde ses empreintes', () => {
    const dbPath = makeTempDbPath();
    const migrationsDir = makeTempDir();
    const files = readdirSync(MIGRATIONS_DIR);
    for (const name of files.filter((file) => file < '025')) copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(migrationsDir, name));
    const old = openDatabase(dbPath, migrationsDir);
    const insert = old.prepare(
      `INSERT INTO books (title, sort_title, authors_json, file_path, file_hash_md5, file_size, format) VALUES (@n, @n, '[]', @n, @n, 1, @format)`,
    );
    const hash = old.prepare('INSERT INTO document_hashes (book_id, hash_md5, partial_md5, is_current) VALUES (?, ?, ?, 1)');
    for (let i = 0; i < 300; i += 1) hash.run(insert.run({ n: `l${i}`, format: i % 3 ? 'epub' : 'cbz' }).lastInsertRowid, `l${i}`, `p${i}`);
    const before = old.prepare('SELECT * FROM books ORDER BY id').all();
    const hashes = old.prepare('SELECT * FROM document_hashes ORDER BY rowid').all();
    old.close();

    for (const name of files.filter((file) => file.startsWith('025'))) copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(migrationsDir, name));
    const db = openDatabase(dbPath, migrationsDir);
    try {
      const books = db.prepare('SELECT * FROM books ORDER BY id').all() as Array<{ uuid: string; uuid_in_file: number }>;
      expect(books.map(({ uuid: _uuid, uuid_in_file: _inFile, found_uuid: _found, ...rest }: Record<string, unknown>) => rest)).toEqual(before);
      expect(new Set(books.map(({ uuid }) => uuid)).size).toBe(300);
      for (const { uuid, uuid_in_file: inFile } of books) {
        expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(inFile).toBe(0);
      }
      expect(db.prepare('SELECT * FROM document_hashes ORDER BY rowid').all()).toEqual(hashes.map((row) => ({ ...(row as object), only_marked_since: 0 })));
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it.each([
    ['vide', 0],
    ['déjà remplie', 1],
  ])('032 : bibliothèque %s, le guide n’apparaît qu’à l’administrateur d’un serveur sans livres', (_, books) => {
    const dbPath = makeTempDbPath();
    const migrationsDir = makeTempDir();
    const files = readdirSync(MIGRATIONS_DIR);
    for (const name of files.filter((file) => file < '032')) copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(migrationsDir, name));
    const old = openDatabase(dbPath, migrationsDir);
    const user = old.prepare("INSERT INTO users (username, password_hash, sync_key_md5, role) VALUES (?, 'x', 'x', ?)");
    user.run('admin', 'admin');
    user.run('membre', 'member');
    const book = old.prepare("INSERT INTO books (title, sort_title, authors_json, file_path, file_hash_md5, file_size, uuid) VALUES ('a', 'a', '[]', 'a', 'a', 1, 'u')");
    for (let i = 0; i < books; i += 1) book.run();
    old.close();
    const db = openDatabase(dbPath);
    try {
      expect(db.prepare('SELECT show_guide, app_installed FROM users ORDER BY id').all()).toEqual([
        { show_guide: books === 0 ? 1 : 0, app_installed: 0 },
        { show_guide: 0, app_installed: 0 },
      ]);
    } finally {
      db.close();
    }
  });
});
