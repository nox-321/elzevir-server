import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModules } from '../src/app.js';
import type { ModuleView } from '../src/modules/manager.js';
import { ModulesRepo, type ModuleLogEntry } from '../src/repos/modules.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';
import { IDLE, manifest, moduleZip, zip } from './helpers/module-zip.js';

const EXAMPLE = fileURLToPath(new URL('../../examples/import-dossier', import.meta.url));

/** Même longueur : l'archive reste cohérente. */
function rename(archive: Buffer, from: string, to: string): Buffer {
  expect(from.length).toBe(to.length);
  return Buffer.from(archive.toString('latin1').replaceAll(from, to), 'latin1');
}

describe('Modules', () => {
  let context: TestContext;
  let admin: ApiClient;
  const folders: string[] = [];

  async function setUp(env: Record<string, string> = { MODULES_ENABLED: 'true' }, moduleTimings = {}): Promise<void> {
    context = await createTestContext(env, { moduleTimings: { stopMs: 300, startMs: 1_000, minuteMs: 20, ...moduleTimings } });
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
  }

  afterEach(async () => {
    await context.close();
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  function newFolder(): string {
    const folder = mkdtempSync(path.join(tmpdir(), 'elzevir-modules-'));
    folders.push(folder);
    return folder;
  }

  function install(archive: Buffer, password: string | null = ADMIN_PASSWORD, client = admin) {
    const form = new FormData();
    if (password !== null) form.append('password', password);
    form.append('file', new Blob([archive]), 'module.zip');
    return client.request('POST', '/api/modules', { form });
  }

  const patch = (json: unknown, id = 'essai') => admin.request('PATCH', `/api/modules/${id}`, { json });
  const view = async () => ((await admin.request('GET', '/api/modules')).body as { modules: ModuleView[] }).modules[0];
  const log = async (id = 'essai') => (await admin.request('GET', `/api/modules/${id}/log`)).body as ModuleLogEntry[];
  const logged = async (text: string, id = 'essai') =>
    vi.waitFor(async () => expect(JSON.stringify(await log(id))).toContain(text), { timeout: 5_000 });

  async function run(code: string, change: Record<string, unknown> = {}): Promise<void> {
    expect((await install(await moduleZip(code, change))).status).toBe(201);
    expect((await patch({ enabled: true })).status).toBe(200);
  }

  describe('installation', () => {
    it('ne fait rien sans MODULES_ENABLED=true', async () => {
      await setUp({});
      expect((await admin.request('GET', '/api/modules')).body).toEqual({ enabled: false, modules: [] });
      expect((await install(await moduleZip(IDLE))).status).toBe(403);
      expect((await patch({ enabled: true })).status).toBe(403);
      expect((await admin.request('DELETE', '/api/modules/essai')).status).toBe(403);
      expect((await admin.request('GET', '/api/modules/essai/log')).status).toBe(403);
      expect(existsSync(context.config.modulesDir)).toBe(false);
      expect(readdirSync(context.config.tmpDir)).toEqual([]);
    });

    it('ne charge pas un module déjà installé quand MODULES_ENABLED est retiré', async () => {
      await setUp();
      const witness = path.join(newFolder(), 'charge');
      await run(`import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(witness)}, 'x'); ${IDLE}`);
      expect(readFileSync(witness, 'utf8')).toBe('x');
      const off = createModules(
        { config: { ...context.config, modulesEnabled: false }, users: context.users, books: context.books, progress: {} as never },
        new ModulesRepo(context.db),
      );
      await off.startAll();
      expect(readFileSync(witness, 'utf8')).toBe('x');
      expect(off.list()).toEqual([]);
    });

    it('est réservée aux administrateurs, avec leur mot de passe', async () => {
      await setUp();
      const archive = await moduleZip(IDLE);
      const member = new ApiClient(context.baseUrl);
      await member.login(MEMBER_USER, MEMBER_PASSWORD);
      expect((await install(archive, MEMBER_PASSWORD, member)).status).toBe(403);
      expect((await member.request('GET', '/api/modules')).status).toBe(403);
      expect((await install(archive, ADMIN_PASSWORD, new ApiClient(context.baseUrl))).status).toBe(401);
      expect((await install(archive, null)).status).toBe(400);
      expect((await install(archive, 'faux mot de passe')).status).toBe(403);
      expect(readdirSync(context.config.tmpDir)).toEqual([]);
      expect(await view()).toBeUndefined();
      for (let attempt = 0; attempt < 9; attempt += 1) await install(archive, 'faux mot de passe');
      expect((await install(archive)).status).toBe(429);
    });

    it('installe désactivé, pour le compte de l’administrateur, sans exécuter le code', async () => {
      await setUp();
      const installed = await install(await moduleZip('throw new Error("chargé");', {}, [['__MACOSX/._index.js', 'x'], ['lib/a.js', '1']]));
      expect(installed).toMatchObject({
        status: 201,
        body: { id: 'essai', version: '1.0.0', previous_version: null, state: 'disabled', user_id: context.adminId, problem: null },
      });
      const home = path.join(context.config.modulesDir, 'essai');
      const [folder] = readdirSync(home);
      expect(readdirSync(path.join(home, folder!)).sort()).toEqual(['elzevir-module.json', 'index.js', 'lib', 'package.json']);
    });

    it.each<[string, () => Promise<Buffer>]>([
      ['chemin qui remonte', async () => rename(await moduleZip(IDLE, {}, [['aaaaaa/fuite.js', 'x']]), 'aaaaaa/', '../../.')],
      ['remontée au milieu', async () => rename(await moduleZip(IDLE, {}, [['aa/bb/fuite.js', 'x']]), 'aa/bb/f', 'aa/../f')],
      ['chemin absolu', async () => rename(await moduleZip(IDLE, {}, [['atmp/fuite.js', 'x']]), 'atmp/', '/tmp/')],
      ['chemin Windows', async () => rename(await moduleZip(IDLE, {}, [['aa/fuite.js', 'x']]), 'aa/f', '..\\f')],
      ['lecteur Windows', async () => rename(await moduleZip(IDLE, {}, [['aaafuite.js', 'x']]), 'aaaf', 'C:\\f')],
      ['segment « . »', async () => rename(await moduleZip(IDLE, {}, [['a/b/fuite.js', 'x']]), 'a/b/', 'a/./')],
      ['lien symbolique', () => moduleZip(IDLE, {}, [['fuite.js', '/etc/passwd', 0o120777]])],
      ['tube nommé', () => moduleZip(IDLE, {}, [['fuite.js', '', 0o010666]])],
      ['bombe', () => moduleZip(IDLE, {}, [['a.bin', Buffer.alloc(60 * 1024 * 1024)], ['b.bin', Buffer.alloc(60 * 1024 * 1024)]])],
      [
        'bombe à la taille mentie',
        async () => {
          const archive = await moduleZip(IDLE, {}, [['a.bin', Buffer.alloc(30 * 1024 * 1024)]]);
          const size = Buffer.alloc(4);
          size.writeUInt32LE(30 * 1024 * 1024);
          return rename(archive, size.toString('latin1'), Buffer.from([1, 0, 0, 0]).toString('latin1'));
        },
      ],
      ['trop de fichiers', () => moduleZip(IDLE, {}, Array.from({ length: 5_001 }, (_, i): [string, string] => [`f${i}`, '']))],
      ['doublon', async () => rename(await moduleZip(IDLE, {}, [['indeX.js', 'x']]), 'indeX.js', 'index.js')],
      ['fichier et dossier du même nom', () => moduleZip(IDLE, {}, [['a', 'x'], ['a/b', 'x']])],
      ['zip tronqué', async () => (await moduleZip(IDLE)).subarray(0, -30)],
      ['autre chose qu’un zip', async () => Buffer.from('bonjour')],
      ['manifeste absent', () => zip([['index.js', IDLE]])],
      ['manifeste dans un dossier', () => zip([['m/elzevir-module.json', manifest()], ['m/index.js', IDLE]])],
      ['index.js absent', () => zip([['elzevir-module.json', manifest()]])],
      ['manifeste illisible', () => zip([['elzevir-module.json', '{'], ['index.js', IDLE]])],
      ['manifeste nul', () => zip([['elzevir-module.json', 'null'], ['index.js', IDLE]])],
      ['identifiant dangereux', () => moduleZip(IDLE, { id: '../x' })],
      ['identifiant trop long', () => moduleZip(IDLE, { id: 'a'.repeat(41) })],
      ['autre interface', () => moduleZip(IDLE, { api: 3 })],
      ['autre type', () => moduleZip(IDLE, { type: 'theme' })],
      ['réglage de type inconnu', () => moduleZip(IDLE, { settings: [{ key: 'a', label: 'A', type: 'html' }] })],
      ['clés de réglage en double', () => moduleZip(IDLE, { settings: [{ key: 'a', label: 'A', type: 'text' }, { key: 'a', label: 'B', type: 'text' }] })],
    ])('refuse un zip hostile ou invalide sans aucun effet : %s', async (_label, build) => {
      await setUp();
      await run(IDLE);
      const files = () => readdirSync(context.config.dataDir, { recursive: true }).map(String).filter((name) => !name.startsWith('elzevir.db')).sort();
      const before = files();
      const refused = await install(await build());
      expect(refused.status, JSON.stringify(refused.body)).toBe(422);
      expect((refused.body as { error: string }).error).toMatch(/^Module refusé/);
      expect(files()).toEqual(before);
      expect(existsSync('/tmp/fuite.js')).toBe(false);
      expect(await view()).toMatchObject({ state: 'running', version: '1.0.0' });
    });

    it('refuse un zip de plus de 20 Mo', async () => {
      await setUp();
      expect((await install(Buffer.alloc(20 * 1024 * 1024 + 1))).status).toBe(413);
      expect(readdirSync(context.config.tmpDir)).toEqual([]);
    });
  });

  describe('fonctionnement', () => {
    const settings = [
      { key: 'path', label: 'Dossier', type: 'text', required: true },
      { key: 'token', label: 'Jeton', type: 'secret' },
    ];

    it('exige les réglages obligatoires et ne renvoie jamais un secret', async () => {
      await setUp();
      const code =
        "export default { start(ctx) { ctx.log(`${ctx.settings.path} ${ctx.settings.token}`); if (ctx.settings.path === 'ko') throw new Error('refus ' + ctx.settings.token); } };";
      await install(await moduleZip(code, { settings }));
      expect((await patch({ enabled: true })).status).toBe(400);
      expect((await patch({ settings: { autre: 'x' } })).status).toBe(400);
      expect((await patch({ user_id: 999 })).status).toBe(404);
      const enabled = await patch({ enabled: true, settings: { path: '/depot', token: 'tres-secret' } });
      expect(enabled).toMatchObject({ status: 200, body: { state: 'running' } });
      expect((enabled.body as ModuleView).settings).toMatchObject([
        { key: 'path', value: '/depot', is_set: true },
        { key: 'token', value: null, is_set: true },
      ]);
      expect((await patch({ settings: { path: '' } })).status).toBe(400);
      expect(await patch({ settings: { path: 'ko' } })).toMatchObject({ body: { state: 'failed', problem: { code: 'start_failed' } } });
      expect(await patch({ settings: { path: 'ok' } })).toMatchObject({ body: { state: 'running', problem: null } });
      const everything = JSON.stringify([await view(), await log()]);
      expect(everything).toContain('/depot •••');
      expect(everything).toContain('refus •••');
      expect(everything).not.toContain('tres-secret');
      expect(await patch({ settings: { token: '' } })).toMatchObject({ body: { settings: [{}, { is_set: false }] } });
    });

    it('met à jour en gardant réglages, état et données, et exécute bien le nouveau code', async () => {
      await setUp();
      const code = `import { appendFileSync } from 'node:fs'; import { v } from './lib.js';
        export default { start(ctx) { appendFileSync(ctx.dataDir + '/trace', v); ctx.log('version ' + v); } };`;
      await install(await moduleZip(code, { settings }, [['lib.js', "export const v = '1';"]]));
      await patch({ enabled: true, user_id: context.memberId, settings: { path: '/depot' } });
      const updated = await install(await moduleZip(code, { version: '2.0.0', settings }, [['lib.js', "export const v = '2';"]]));
      expect(updated).toMatchObject({
        status: 200,
        body: { version: '2.0.0', previous_version: '1.0.0', state: 'running', user_id: context.memberId, settings: [{ value: '/depot' }, {}] },
      });
      await logged('version 2');
      const home = path.join(context.config.modulesDir, 'essai');
      expect(readFileSync(path.join(home, 'data', 'trace'), 'utf8')).toBe('12');
      expect(readdirSync(home).filter((name) => name.startsWith('code-'))).toHaveLength(1);
      const incomplete = await install(await moduleZip(IDLE, { settings: [...settings, { key: 'neuf', label: 'Neuf', type: 'text', required: true }] }));
      expect(incomplete).toMatchObject({ body: { state: 'failed', problem: { code: 'incomplete', detail: 'Neuf' } } });
    });

    it('entrée du menu : absente par défaut, réglable, gardée à la mise à jour, sans redémarrer le module', async () => {
      await setUp();
      expect((await install(await moduleZip(IDLE))).body).toMatchObject({ menu: { shown: false, label: '' } });
      expect((await patch({ menu: { shown: true } })).body).toMatchObject({ state: 'disabled', menu: { shown: true, label: '' } });
      await patch({ enabled: true });
      const before = await log();
      expect((await patch({ menu: { label: '  Douze lettre  ' } })).body).toMatchObject({ state: 'running', menu: { shown: true, label: 'Douze lettre' } });
      for (const menu of [{ label: 'Treize lettres' }, { shown: 1 }, { autre: true }]) expect((await patch({ menu })).status).toBe(400);
      expect(await log()).toEqual(before);
      await install(await moduleZip(IDLE, { version: '2.0.0' }));
      expect(await view()).toMatchObject({ version: '2.0.0', state: 'running', menu: { shown: true, label: 'Douze lettre' } });
      expect((await patch({ menu: { label: '' } })).body).toMatchObject({ menu: { shown: true, label: '' } });
    });

    it('addBook : mêmes réponses que la route, pour le compte destinataire', async () => {
      await setUp();
      const folder = newFolder();
      writeFileSync(path.join(folder, 'bon'), await buildEpub({ title: null }));
      writeFileSync(path.join(folder, 'mauvais'), 'bonjour');
      chmodSync(path.join(folder, 'bon'), 0o444);
      await run(`
        import { copyFile, symlink, link } from 'node:fs/promises';
        const from = ${JSON.stringify(folder)};
        const attempt = async (ctx, label, book) => {
          try { ctx.log(label + '=' + JSON.stringify(await ctx.addBook(book))); } catch (error) { ctx.log(label + '!' + (error.status ?? error.name)); }
        };
        export default { start(ctx) {
          ctx.every(10000, async () => {
            for (const label of ['un', 'deux']) {
              await copyFile(from + '/bon', ctx.tmpDir + '/bon');
              await attempt(ctx, label, { path: ctx.tmpDir + '/bon', name: '../../Mon livre.epub' });
            }
            await copyFile(from + '/mauvais', ctx.tmpDir + '/mauvais');
            await attempt(ctx, 'invalide', { path: ctx.tmpDir + '/mauvais', name: 'x.epub' });
            await copyFile(from + '/bon', ctx.tmpDir + '/bon');
            await attempt(ctx, 'extension', { path: ctx.tmpDir + '/bon', name: 'x.pdf' });
            await attempt(ctx, 'original', { path: from + '/bon', name: 'x.epub' });
            await symlink(from + '/bon', ctx.tmpDir + '/lien');
            await attempt(ctx, 'lien', { path: ctx.tmpDir + '/lien', name: 'x.epub' });
            await symlink(from, ctx.tmpDir + '/dossier');
            await attempt(ctx, 'dossier', { path: ctx.tmpDir + '/dossier/bon', name: 'x.epub' });
            await link(from + '/bon', ctx.tmpDir + '/dur');
            await attempt(ctx, 'dur', { path: ctx.tmpDir + '/dur', name: 'x.epub' });
            ctx.log('fini');
          });
        } };`);
      await logged('fini');
      const messages = (await log()).map(({ message }) => message).reverse();
      const [book] = context.books.list(context.adminId, { page: 1, perPage: 10 }).items;
      expect(book?.title).toBe('Mon livre');
      expect(messages.filter((message) => /[=!]/.test(message))).toEqual([
        `un={"status":"added","id":${book?.id}}`,
        `deux={"status":"present","id":${book?.id}}`,
        'invalide!422',
        'extension!415',
        'original!Error',
        'lien!Error',
        'dossier!Error',
        'dur!Error',
      ]);
      expect(existsSync(path.join(folder, 'bon'))).toBe(true);
      expect(await view()).toMatchObject({ last_run: { ok: true, at: expect.any(Number) } });

      expect((await admin.request('DELETE', '/api/modules/essai')).status).toBe(204);
      expect(existsSync(path.join(context.config.modulesDir, 'essai'))).toBe(false);
      expect(await view()).toBeUndefined();
      expect(context.books.list(context.adminId, { page: 1, perPage: 10 }).total).toBe(1);
    });

    it('every : 5 minutes au moins, jamais deux exécutions à la fois ; une erreur n’arrête rien', async () => {
      await setUp({ MODULES_ENABLED: 'true' }, { minuteMs: 10 });
      const trace = path.join(newFolder(), 'trace');
      await run(`
        import { appendFileSync } from 'node:fs';
        let running = 0, count = 0;
        export default { start(ctx) { ctx.every(0, async () => {
          running += 1; count += 1;
          appendFileSync(${JSON.stringify(trace)}, running + ' ' + Date.now() + '\\n');
          await new Promise((resolve) => setTimeout(resolve, 80));
          running -= 1;
          if (count === 2) throw new Error('panne passagère');
        }); } };`);
      const lines = () => (existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n') : []).map((line) => line.split(' ').map(Number));
      await vi.waitFor(() => expect(lines().length).toBeGreaterThan(3), { timeout: 5_000 });
      expect(lines().every(([running]) => running === 1)).toBe(true);
      expect(lines()[1]![1]! - lines()[0]![1]!).toBeGreaterThanOrEqual(75);
      await logged('panne passagère');
      expect(await view()).toMatchObject({ state: 'running' });

      expect(await patch({ enabled: false })).toMatchObject({ body: { state: 'disabled' } });
      const count = lines().length;
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(lines()).toHaveLength(count);
    });

    it.each([
      ['erreur au chargement', 'throw new Error("raté");'],
      ['syntaxe', 'export default {'],
      ['sans start', 'export default {};'],
      ['start en échec', 'export default { async start() { throw new Error("raté"); } };'],
      ['start sans fin', 'export default { start() { return new Promise(() => {}); } };'],
      ['paramètres faux', 'export default { start(ctx) { ctx.every("5", () => {}); } };'],
    ])('signale un module en échec sans gêner la bibliothèque : %s', async (_label, code) => {
      await setUp();
      await run(code);
      expect(await view()).toMatchObject({ state: 'failed', problem: { code: 'start_failed', detail: expect.any(String) } });
      expect((await admin.request('GET', '/api/books')).status).toBe(200);
      expect(await patch({ enabled: false })).toMatchObject({ body: { state: 'disabled', problem: null } });
    });

    it('sans destinataire (compte supprimé), rien n’est déposé et rien n’est cassé', async () => {
      await setUp();
      await run(`
        import { writeFile } from 'node:fs/promises';
        export default { start(ctx) { ctx.every(5, async () => {
          await writeFile(ctx.tmpDir + '/a', 'x');
          await ctx.addBook({ path: ctx.tmpDir + '/a', name: 'a.epub' });
        }); } };`);
      await patch({ user_id: context.memberId });
      context.users.deleteAccount(context.adminId, context.memberId, 'delete');
      await logged('Choisissez le compte');
      expect(await view()).toMatchObject({ user_id: null, last_run: { ok: false } });
      expect((await patch({ enabled: true })).status).toBe(400);
      expect((await patch({ user_id: context.adminId })).status).toBe(200);
    });

    it('ne garde que les 200 dernières lignes du journal', async () => {
      await setUp();
      await run("export default { start(ctx) { for (let i = 0; i < 300; i += 1) ctx.log('ligne ' + i + '\\nsuite'); } };");
      const entries = await log();
      expect(entries).toHaveLength(200);
      expect(entries[1]?.message).toBe('ligne 299 suite');
    });
  });

  it('exemple « import depuis un dossier » : ajoute les livres sans jamais toucher aux fichiers', async () => {
    await setUp({ MODULES_ENABLED: 'true' }, { minuteMs: 30 });
    const folder = newFolder();
    const old = new Date(Date.now() - 3_600_000);
    const put = (name: string, content: Buffer | string, date = old) => {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      writeFileSync(path.join(folder, name), content);
      utimesSync(path.join(folder, name), date, date);
    };
    const first = await buildEpub({ title: 'Premier', chapterText: '1' });
    put('Premier.epub', first);
    chmodSync(path.join(folder, 'Premier.epub'), 0o444);
    put('sous/Second.epub', await buildEpub({ title: 'Second', chapterText: '2' }));
    put('casse.epub', 'bonjour');
    put('notes.txt', 'x');
    put('.cache.epub', await buildEpub({ title: 'Caché', chapterText: '3' }));
    put('recent.epub', await buildEpub({ title: 'Récent', chapterText: '4' }), new Date());
    symlinkSync('/etc/passwd', path.join(folder, 'lien.epub'));
    const before = readdirSync(folder, { recursive: true }).map(String);

    const archive = await zip(['elzevir-module.json', 'index.js'].map((name): [string, Buffer] => [name, readFileSync(path.join(EXAMPLE, name))]));
    expect((await install(archive)).status).toBe(201);
    await patch({ enabled: true, settings: { path: folder } }, 'import-dossier');
    await logged('Second.epub', 'import-dossier');
    const titles = () => context.books.list(context.adminId, { page: 1, perPage: 10 }).items.map(({ title }) => title).sort();
    expect(titles()).toEqual(['Premier', 'Second']);

    put('Troisième.epub', await buildEpub({ title: 'Troisième', chapterText: '5' }));
    await logged('Troisième.epub', 'import-dossier');
    expect(titles()).toEqual(['Premier', 'Second', 'Troisième']);
    expect(readdirSync(folder, { recursive: true }).map(String).sort()).toEqual([...before, 'Troisième.epub'].sort());
    expect(readFileSync(path.join(folder, 'Premier.epub')).equals(first)).toBe(true);
    const messages = (await log('import-dossier')).map(({ message }) => message);
    expect(messages.filter((message) => message.startsWith('Refusé : casse.epub'))).toHaveLength(1);
    await patch({ enabled: false }, 'import-dossier');
    expect(readdirSync(path.join(context.config.modulesDir, 'import-dossier', 'tmp'))).toEqual([]);
  });
});

/** Serveur réel : seul un vrai processus montre ce qui se passe après un arrêt brutal. */
describe('Démarrage après un module fautif', () => {
  const ENTRY = fileURLToPath(new URL('../src/index.ts', import.meta.url));
  let dataDir: string;
  let port: number;
  const children = new Set<ReturnType<typeof spawn>>();

  function prepare(): void {
    dataDir = mkdtempSync(path.join(tmpdir(), 'elzevir-crash-'));
    port = 20_000 + Math.floor(Math.random() * 12_000);
  }

  afterEach(() => {
    for (const child of children) child.kill('SIGKILL');
    children.clear();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function boot() {
    const child = spawn(process.execPath, ['--import', 'tsx', ENTRY], {
      cwd: path.dirname(path.dirname(ENTRY)),
      env: { ...process.env, DATA_DIR: dataDir, PORT: String(port), ADMIN_USER, ADMIN_PASSWORD, TRUST_PROXY: '0', MODULES_ENABLED: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    let output = '';
    child.stdout.on('data', (chunk) => (output += String(chunk)));
    child.stderr.on('data', (chunk) => (output += String(chunk)));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    await vi.waitFor(() => expect(output).toContain('écoute sur le port'), { timeout: 15_000 });
    return { child, exited };
  }

  async function login(): Promise<ApiClient> {
    const client = new ApiClient(`http://127.0.0.1:${port}`);
    expect((await client.login(ADMIN_USER, ADMIN_PASSWORD)).status).toBe(200);
    return client;
  }

  async function installAndEnable(code: string): Promise<void> {
    const client = await login();
    const form = new FormData();
    form.append('password', ADMIN_PASSWORD);
    form.append('file', new Blob([await moduleZip(code)]), 'm.zip');
    expect((await client.request('POST', '/api/modules', { form })).status).toBe(201);
    // Le serveur peut s'arrêter, ou se figer, avant de répondre.
    await Promise.race([
      client.request('PATCH', '/api/modules/essai', { json: { enabled: true } }).catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 1_500)),
    ]);
  }

  const state = async () => ((await (await login()).request('GET', '/api/modules')).body as { modules: ModuleView[] }).modules[0];

  it.each([
    ['process.exit au démarrage', 'export default { start() { process.exit(7); } };', false],
    ['boucle sans fin au démarrage', 'export default { start() { for (;;); } };', true],
    ['erreur non traitée, plus tard', 'export default { start() { setTimeout(() => { throw new Error("oubliée"); }, 300); } };', false],
    ['promesse refusée dans une tâche', 'export default { start(ctx) { ctx.every(5, () => { Promise.reject(new Error("oubliée")); }); } };', false],
  ])('%s', async (_label, code, hangs) => {
    prepare();
    const first = await boot();
    await installAndEnable(code);
    if (hangs) first.child.kill('SIGKILL');
    await first.exited;
    const second = await boot();
    await vi.waitFor(async () => expect(await state()).toMatchObject({ state: 'disabled', problem: { code: 'crashed' } }), { timeout: 5_000 });
    second.child.kill('SIGTERM');
    expect(await second.exited).toBe(0);
  });

  it('un arrêt normal, même juste après l’activation, n’accuse personne', async () => {
    prepare();
    const first = await boot();
    await installAndEnable('export default { start(ctx) { ctx.every(5, () => new Promise((resolve) => setTimeout(resolve, 60000))); } };');
    first.child.kill('SIGTERM');
    expect(await first.exited).toBe(0);
    await boot();
    await vi.waitFor(async () => expect(await state()).toMatchObject({ state: 'running', problem: null }), { timeout: 5_000 });
  });
});
