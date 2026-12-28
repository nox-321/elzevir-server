import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { restoreBackup } from '../src/server-backup/restore.js';
import type { BackupOverview } from '../src/server-backup/service.js';
import { writeBackup } from '../src/server-backup/write.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';
import { IDLE, moduleZip, zip, type Entries } from './helpers/module-zip.js';

const GIB = 1024 ** 3;
const DAY = 86_400;

describe('Sauvegarde du serveur entier', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let free: number;
  let now: number;
  let folder: string;

  beforeEach(async () => {
    free = 10 * GIB;
    now = 1_800_000_000;
    context = await createTestContext(
      { MODULES_ENABLED: 'true', OPDS_ALLOW_HTTP: 'true' },
      { backupOptions: { freeBytes: () => Promise.resolve(free), now: () => now } },
    );
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    folder = mkdtempSync(path.join(tmpdir(), 'elzevir-sauvegarde-'));
  });

  afterEach(async () => {
    await context.close();
    rmSync(folder, { recursive: true, force: true });
  });

  const dataFile = (...parts: string[]) => path.join(context.config.dataDir, ...parts);
  const targetConfig = (name = 'cible'): Config => loadConfig({ DATA_DIR: path.join(folder, name) } as NodeJS.ProcessEnv);

  /** Livre, réglage de compte, module avec une base ouverte en WAL, police. */
  async function fill(): Promise<{ bookPath: string; moduleDb: Database.Database }> {
    expect((await member.upload(await buildEpub())).status).toBe(201);
    expect((await member.request('PATCH', '/api/auth/me', { json: { language: 'en' } })).status).toBe(200);
    const form = new FormData();
    form.append('password', ADMIN_PASSWORD);
    form.append('file', new Blob([await moduleZip(IDLE)]), 'essai.zip');
    expect((await admin.request('POST', '/api/modules', { form })).status).toBe(201);
    mkdirSync(dataFile('modules', 'essai', 'data'), { recursive: true });
    mkdirSync(dataFile('modules', 'essai', 'tmp'), { recursive: true });
    writeFileSync(dataFile('modules', 'essai', 'data', 'etat.json'), '{"vu":1}');
    writeFileSync(dataFile('modules', 'essai', 'tmp', 'brouillon'), 'x');
    symlinkSync('/etc/passwd', dataFile('modules', 'essai', 'data', 'lien'));
    const moduleDb = new Database(dataFile('modules', 'essai', 'data', 'cache.db'));
    moduleDb.pragma('journal_mode = WAL');
    moduleDb.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('dans le journal')");
    writeFileSync(dataFile('fonts', '1.ttf'), 'police');
    writeFileSync(dataFile('elzevir.avant-015.db'), 'ancienne');
    const { file_path: bookPath } = context.db.prepare('SELECT file_path FROM books').get() as { file_path: string };
    return { bookPath, moduleDb };
  }

  const ticket = async (json: Record<string, unknown>, client = admin) => client.request('POST', '/api/server-backups/tickets', { json });
  const fetchTicket = (url: string, cookie = admin.cookie) => fetch(`${context.baseUrl}${url}`, { headers: { cookie } });

  async function download(books = true): Promise<string> {
    const issued = await ticket({ password: ADMIN_PASSWORD, books });
    expect(issued.status).toBe(201);
    const response = await fetchTicket((issued.body as { url: string }).url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(books ? /"elzevir-\d{8}-\d{6}\.zip"$/ : /-no-books\.zip"$/);
    const file = path.join(folder, `${books ? 'complete' : 'legere'}.zip`);
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    return file;
  }

  it('aller-retour, serveur en marche, vers un dossier vide puis non vide', async () => {
    const { bookPath, moduleDb } = await fill();
    context.db.prepare("UPDATE modules SET guard = 'busy'").run();
    const archive = await download();
    await expect.poll(() => readdirSync(context.config.tmpDir)).toEqual([]);
    moduleDb.close();

    const target = targetConfig();
    const first = await restoreBackup(target, archive);
    expect(first).toMatchObject({ summary: { books: true, elzevir: '1.5.0' }, missingBooks: 0, previous: null });
    const check = () => {
      expect(readFileSync(path.join(target.booksDir, bookPath))).toEqual(readFileSync(dataFile('books', bookPath)));
      expect(readdirSync(target.coversDir)).toEqual(readdirSync(context.config.coversDir));
      expect(readFileSync(path.join(target.dataDir, 'session.secret'))).toEqual(readFileSync(dataFile('session.secret')));
      expect(statSync(path.join(target.dataDir, 'session.secret')).mode & 0o777).toBe(0o600);
      expect(readFileSync(path.join(target.fontsDir, '1.ttf'), 'utf8')).toBe('police');
      const data = path.join(target.modulesDir, 'essai', 'data');
      expect(readdirSync(data).sort()).toEqual(['cache.db', 'etat.json']);
      expect(existsSync(path.join(target.modulesDir, 'essai', 'tmp'))).toBe(false);
      expect(existsSync(path.join(target.dataDir, 'elzevir.avant-015.db'))).toBe(false);
      const copy = new Database(path.join(data, 'cache.db'), { readonly: true });
      expect(copy.prepare('SELECT v FROM t').pluck().get()).toBe('dans le journal');
      copy.close();
      const db = openDatabase(target.databasePath);
      expect(db.prepare('SELECT username, language FROM users ORDER BY id').all()).toEqual([
        { username: ADMIN_USER, language: 'auto' },
        { username: MEMBER_USER, language: 'en' },
      ]);
      const { guard, folder: code } = db.prepare('SELECT guard, folder FROM modules').get() as { guard: null; folder: string };
      expect(guard).toBeNull();
      expect(readFileSync(path.join(target.modulesDir, 'essai', code, 'index.js'), 'utf8')).toBe(IDLE);
      return db;
    };
    const db = check();

    // Base en service : refus, et rien ne bouge.
    db.prepare("UPDATE users SET language = 'fr'").run();
    await expect(restoreBackup(target, archive)).rejects.toThrow('en marche');
    db.close();
    writeFileSync(path.join(target.booksDir, 'intrus.epub'), 'x');
    const second = await restoreBackup(target, archive);
    check().close();
    expect(existsSync(path.join(target.booksDir, 'intrus.epub'))).toBe(false);
    expect(readFileSync(path.join(second.previous!, 'books', 'intrus.epub'), 'utf8')).toBe('x');
    const old = new Database(path.join(second.previous!, 'elzevir.db'), { readonly: true });
    expect(old.prepare('SELECT DISTINCT language FROM users').pluck().all()).toEqual(['fr']);
    old.close();
    expect(readdirSync(target.dataDir).filter((name) => name.startsWith('restauration-'))).toEqual([]);
  });

  it('sans les livres : le dit, garde ceux qui sont là, compte les manquants', async () => {
    const { bookPath, moduleDb } = await fill();
    moduleDb.close();
    const archive = await download(false);
    const target = targetConfig();
    expect(await restoreBackup(target, archive)).toMatchObject({ summary: { books: false }, missingBooks: 1 });
    mkdirSync(path.dirname(path.join(target.booksDir, bookPath)), { recursive: true });
    writeFileSync(path.join(target.booksDir, bookPath), 'livre en place');
    expect(await restoreBackup(target, archive)).toMatchObject({ missingBooks: 0 });
    expect(readFileSync(path.join(target.booksDir, bookPath), 'utf8')).toBe('livre en place');
  });

  it('recopie un livre modifié et prend un livre ajouté pendant la sauvegarde', async () => {
    const { bookPath, moduleDb } = await fill();
    moduleDb.close();
    const file = path.join(folder, 'vivante.zip');
    const chunks: Buffer[] = [];
    const corrected = Buffer.from('livre corrigé');
    const added = Buffer.from('livre ajouté');
    const md5 = (content: Buffer) => createHash('md5').update(content).digest('hex');
    const output = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        // Le premier livre vient d'être lu.
        if (chunks.length === 0) {
          writeFileSync(dataFile('books', bookPath), corrected);
          writeFileSync(dataFile('books', 'ajout.epub'), added);
          context.db.prepare('UPDATE books SET file_hash_md5 = ?').run(md5(corrected));
          context.db
            .prepare("INSERT INTO books (title, sort_title, file_path, file_hash_md5, file_size) VALUES ('A', 'A', 'ajout.epub', ?, 1)")
            .run(md5(added));
        }
        chunks.push(chunk);
        callback();
      },
    });
    await writeBackup({ config: context.config, db: context.db }, { books: true, output, signal: new AbortController().signal, workDir: folder });
    writeFileSync(file, Buffer.concat(chunks));
    const target = targetConfig();
    expect(await restoreBackup(target, file)).toMatchObject({ missingBooks: 0 });
    expect(readFileSync(path.join(target.booksDir, bookPath))).toEqual(corrected);
    expect(readFileSync(path.join(target.booksDir, 'ajout.epub'))).toEqual(added);
  });

  it('un livre absent ou abîmé sur le disque n’empêche pas la sauvegarde', async () => {
    const { bookPath, moduleDb } = await fill();
    moduleDb.close();
    writeFileSync(dataFile('books', bookPath), 'abîmé');
    const target = targetConfig();
    expect(await restoreBackup(target, await download())).toMatchObject({ missingBooks: 0 });
    expect(readFileSync(path.join(target.booksDir, bookPath), 'utf8')).toBe('abîmé');
    rmSync(dataFile('books', bookPath));
    expect(await restoreBackup(target, await download())).toMatchObject({ missingBooks: 1 });
  });

  describe('archives refusées, sans toucher aux données', () => {
    let target: Config;
    let database: Buffer;
    const sha = (content: Buffer | string) => createHash('sha256').update(content).digest('hex');

    beforeEach(() => {
      target = targetConfig();
      mkdirSync(target.dataDir, { recursive: true });
      writeFileSync(path.join(target.dataDir, 'session.secret'), 'en place');
      const file = path.join(folder, 'base.db');
      const db = openDatabase(file);
      db.pragma('journal_mode = DELETE');
      db.close();
      database = readFileSync(file);
    });

    afterEach(() => {
      expect(readdirSync(target.dataDir)).toEqual(['session.secret']);
      expect(readFileSync(path.join(target.dataDir, 'session.secret'), 'utf8')).toBe('en place');
      expect(existsSync(path.join(folder, 'evade'))).toBe(false);
    });

    interface Forged {
      extra?: Array<{ path: string; content?: string; sha256?: string; mode?: number }>;
      db?: Buffer;
      patch?: (archive: Buffer) => Buffer;
      format?: number;
    }
    async function forge({ extra = [], db = database, patch = (archive) => archive, format = 1 }: Forged): Promise<string> {
      const described = [
        { path: 'elzevir.db', content: db },
        { path: 'session.secret', content: 'secret' },
        ...extra.map((file) => ({ content: 'x', ...file })),
      ];
      const entries: Entries = described.map((file, index) => [`e${index}`, file.content, 'mode' in file ? file.mode : undefined]);
      const files = described.map((file, index) => ({
        path: file.path,
        entry: `e${index}`,
        size: Buffer.byteLength(file.content),
        sha256: ('sha256' in file ? file.sha256 : undefined) ?? sha(file.content),
      }));
      entries.push(['elzevir-backup.json', JSON.stringify({ format, elzevir: '1.5.0', created_at: 1, books: true, files })]);
      const file = path.join(folder, 'forge.zip');
      writeFileSync(file, patch(await zip(entries)));
      return file;
    }
    const refuse = async (forged: Forged, reason: string | RegExp) => expect(restoreBackup(target, await forge(forged))).rejects.toThrow(reason);

    it('chemins qui sortent ou inattendus', async () => {
      for (const bad of ['../evade', 'books/../../evade', '/tmp/evade', 'books//x', 'books/./x', 'books\\x', 'books', 'tmp/x', 'elzevir.db-wal', 'books/a\nb']) {
        await refuse({ extra: [{ path: bad }] }, 'Chemin refusé');
      }
      // Nom d'entrée falsifié : « aaaevade » devient « ../evade ».
      const renamed = (archive: Buffer) => Buffer.from(archive.toString('latin1').replaceAll('aaaevade', '../evade'), 'latin1');
      const file = path.join(folder, 'noms.zip');
      writeFileSync(file, renamed(await zip([['aaaevade', 'x'], ['elzevir-backup.json', '{}']])));
      await expect(restoreBackup(target, file)).rejects.toThrow('Archive refusée');
    });

    it('liens, doublons, fichier pris pour un dossier', async () => {
      await refuse({ extra: [{ path: 'books/lien', content: '/etc/passwd', mode: 0o120777 }] }, 'autre chose que des fichiers');
      await refuse({ extra: [{ path: 'books/a' }, { path: 'books/a' }] }, 'deux fois');
      await refuse({ extra: [{ path: 'books/a' }, { path: 'books/a/b' }] }, /EEXIST|ENOTDIR/);
      await refuse({ patch: (archive) => Buffer.from(archive.toString('latin1').replaceAll('e1', 'e0'), 'latin1') }, 'deux fois');
    });

    it('contenu modifié, archive tronquée, format inconnu', async () => {
      await refuse({ extra: [{ path: 'books/a', sha256: sha('autre') }] }, 'abîmé');
      await refuse({ patch: (archive) => archive.subarray(0, archive.length - 200) }, 'Archive refusée');
      await refuse({ format: 2 }, 'format connu');
      const file = path.join(folder, 'autre.zip');
      writeFileSync(file, await zip([['a', 'x']]));
      await expect(restoreBackup(target, file)).rejects.toThrow("n'est pas une sauvegarde");
    });

    it('base plus récente, étrangère ou abîmée', async () => {
      const file = path.join(folder, 'base.db');
      const db = new Database(file);
      db.exec("INSERT INTO schema_migrations (name) VALUES ('999_futur.sql')");
      db.close();
      await refuse({ db: readFileSync(file) }, 'plus récente');
      await refuse({ db: Buffer.from('pas une base') }, "n'est pas une base");
      const damaged = Buffer.from(database);
      damaged.fill(0xff, 4096, 12_288);
      await refuse({ db: damaged }, /abîmée|n'est pas une base/);
    });

    it('disque insuffisant', async () => {
      await expect(restoreBackup(target, await forge({}), { freeBytes: () => Promise.resolve(1024) })).rejects.toThrow('Espace disque insuffisant');
    });

    it('--check vérifie sans rien remplacer', async () => {
      expect(await restoreBackup(target, await forge({}), { checkOnly: true })).toMatchObject({ files: 2, previous: null });
    });
  });

  it('remet tout en place si le remplacement échoue', async () => {
    const { moduleDb } = await fill();
    moduleDb.close();
    const archive = await download();
    const target = targetConfig();
    await restoreBackup(target, archive);
    writeFileSync(path.join(target.booksDir, 'temoin'), 'x');
    const before = readdirSync(target.dataDir).sort();
    // `modules` devient impossible à remplacer : un dossier du même nom attend déjà dans celui des anciennes données.
    const stampNow = new Date().toISOString().slice(0, 17).replace(/[-:]/g, '').replace('T', '-');
    for (let second = 0; second < 60; second += 1) writeFileSync(path.join(target.dataDir, `avant-restauration-${stampNow}${String(second).padStart(2, '0')}`), '');
    await expect(restoreBackup(target, archive)).rejects.toThrow('EEXIST');
    expect(readdirSync(target.dataDir).filter((name) => !name.startsWith('avant-')).sort()).toEqual(before);
    expect(existsSync(path.join(target.booksDir, 'temoin'))).toBe(true);
  });

  it('réservée à une session administrateur, mot de passe redemandé, lien à usage unique', async () => {
    expect((await fetch(`${context.baseUrl}/api/server-backups`)).status).toBe(401);
    const basic = { authorization: `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64')}` };
    expect((await fetch(`${context.baseUrl}/api/server-backups`, { headers: basic })).status).toBe(401);
    for (const [method, url, json] of [
      ['GET', '/api/server-backups', undefined],
      ['PUT', '/api/server-backups/settings', { schedule: 'daily', keep: 1, books: true }],
      ['POST', '/api/server-backups/tickets', { password: MEMBER_PASSWORD }],
      ['GET', '/api/server-backups/tickets/x', undefined],
      ['DELETE', '/api/server-backups/copies/x', undefined],
    ] as const) {
      expect((await member.request(method, url, json ? { json } : {})).status, url).toBe(403);
    }

    expect((await ticket({ password: 'faux' })).status).toBe(403);
    expect((await ticket({})).status).toBe(400);
    const { url } = (await ticket({ password: ADMIN_PASSWORD })).body as { url: string };
    expect((await fetchTicket(url, member.cookie)).status).toBe(403);
    // Un autre administrateur ne peut pas s'en servir.
    context.db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(context.memberId);
    expect((await fetchTicket(url, member.cookie)).status).toBe(404);
    expect((await fetch(`${context.baseUrl}${url}`, { method: 'HEAD', headers: { cookie: admin.cookie } })).status).toBe(404);
    const used = await fetchTicket(url);
    expect(used.status).toBe(200);
    await used.arrayBuffer();
    expect((await fetchTicket(url)).status).toBe(404);
    const late = (await ticket({ password: ADMIN_PASSWORD })).body as { url: string };
    now += 61;
    expect((await fetchTicket(late.url)).status).toBe(404);
  });

  it('refuse sans place, une seule à la fois, et se remet d’un téléchargement abandonné', async () => {
    free = 1024;
    const refused = await ticket({ password: ADMIN_PASSWORD });
    expect(refused.status).toBe(507);
    expect(JSON.stringify(refused.body)).toContain('Espace disque');
    free = 10 * GIB;

    writeFileSync(dataFile('covers', 'grosse.jpg'), Buffer.alloc(60 * 1024 * 1024, 1));
    const { url } = (await ticket({ password: ADMIN_PASSWORD })).body as { url: string };
    const abort = new AbortController();
    const response = await fetch(`${context.baseUrl}${url}`, { headers: { cookie: admin.cookie }, signal: abort.signal });
    expect(response.status).toBe(200);
    expect((await ticket({ password: ADMIN_PASSWORD })).status).toBe(409);
    abort.abort();
    await expect.poll(async () => ((await admin.request('GET', '/api/server-backups')).body as BackupOverview).running).toBe(false);
    await expect.poll(() => readdirSync(context.config.tmpDir)).toEqual([]);
    expect((await ticket({ password: ADMIN_PASSWORD })).status).toBe(201);
  });

  describe('copie automatique', () => {
    const overview = async () => (await admin.request('GET', '/api/server-backups')).body as BackupOverview;
    const configure = (json: unknown) => admin.request('PUT', '/api/server-backups/settings', { json });
    const idle = () => expect.poll(async () => (await overview()).running).toBe(false);

    it('désactivée par défaut ; quotidienne, ne garde que le nombre demandé', async () => {
      expect(await overview()).toMatchObject({ settings: { schedule: 'off', keep: 3, books: true }, copies: [], failure: null, folder: { same_volume: true } });
      await context.serverBackups.runIfDue();
      expect(existsSync(context.config.backupDir)).toBe(false);
      for (const bad of [{ schedule: 'hourly', keep: 3, books: true }, { schedule: 'daily', keep: 0, books: true }, { schedule: 'daily', keep: 31, books: true }]) {
        expect((await configure(bad)).status).toBe(400);
      }

      expect((await configure({ schedule: 'daily', keep: 2, books: false })).status).toBe(200);
      await expect.poll(async () => (await overview()).copies.length).toBe(1);
      await idle();
      writeFileSync(path.join(context.config.backupDir, 'a-moi.zip'), 'x');
      now += DAY - 10;
      await context.serverBackups.runIfDue();
      expect((await overview()).copies).toHaveLength(1);
      for (let day = 0; day < 3; day += 1) {
        now += DAY;
        await context.serverBackups.runIfDue();
      }
      const { copies, last_success_at: last } = await overview();
      expect(copies).toHaveLength(2);
      expect(last).toBe(now);
      expect(existsSync(path.join(context.config.backupDir, 'a-moi.zip'))).toBe(true);
      const [copy] = copies;
      expect(copy).toMatchObject({ books: false });
      expect(statSync(path.join(context.config.backupDir, copy!.name)).mode & 0o777).toBe(0o600);

      const { url } = (await ticket({ password: ADMIN_PASSWORD, name: copy!.name })).body as { url: string };
      const file = path.join(folder, 'auto.zip');
      writeFileSync(file, Buffer.from(await (await fetchTicket(url)).arrayBuffer()));
      expect(await restoreBackup(targetConfig(), file)).toMatchObject({ summary: { books: false } });

      for (const name of ['a-moi.zip', '..%2Felzevir.db', 'inconnu']) {
        expect((await admin.request('DELETE', `/api/server-backups/copies/${name}`)).status).toBe(404);
      }
      expect((await ticket({ password: ADMIN_PASSWORD, name: '../elzevir.db' })).status).toBe(404);
      expect((await admin.request('DELETE', `/api/server-backups/copies/${copy!.name}`)).status).toBe(204);
      expect((await overview()).copies).toHaveLength(1);
    });

    it('un échec est signalé, ne laisse rien, garde les anciennes copies et n’est réessayé que plus tard', async () => {
      await configure({ schedule: 'weekly', keep: 1, books: true });
      await expect.poll(async () => (await overview()).copies.length).toBe(1);
      await idle();
      const [kept] = (await overview()).copies;
      now += 7 * DAY;
      free = 1024;
      await context.serverBackups.runIfDue();
      expect(await overview()).toMatchObject({ failure: { code: 'space', at: now }, copies: [kept] });
      expect(readdirSync(context.config.backupDir)).toEqual([kept!.name]);
      free = 10 * GIB;
      now += 3600;
      await context.serverBackups.runIfDue();
      expect((await overview()).failure).not.toBeNull();
      now += 6 * 3600;
      await context.serverBackups.runIfDue();
      const after = await overview();
      expect(after.failure).toBeNull();
      expect(after.copies).toHaveLength(1);
      expect(after.copies[0]!.name).not.toBe(kept!.name);
    });

    it('dossier inutilisable : signalé', async () => {
      writeFileSync(context.config.backupDir, 'un fichier');
      await configure({ schedule: 'daily', keep: 1, books: true });
      await expect.poll(async () => (await overview()).failure?.code).toBe('folder');
    });
  });

  it('BACKUP_DIR ne peut pas être dans un dossier sauvegardé', () => {
    const load = (backupDir: string) => loadConfig({ DATA_DIR: folder, BACKUP_DIR: backupDir } as NodeJS.ProcessEnv).backupDir;
    for (const bad of ['books', 'modules/x', 'tmp']) expect(() => load(path.join(folder, bad))).toThrow('BACKUP_DIR');
    expect(load('')).toBe(path.join(folder, 'backups'));
    expect(load(path.join(folder, 'booksellers'))).toBe(path.join(folder, 'booksellers'));
  });
});
