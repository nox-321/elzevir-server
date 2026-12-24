import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModuleView } from '../src/modules/manager.js';
import { RouteTable } from '../src/modules/router.js';
import type { ModuleLogEntry } from '../src/repos/modules.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';
import { IDLE, moduleZip, zip, type Entries } from './helpers/module-zip.js';

const example = (name: string) => fileURLToPath(new URL(`../../examples/${name}`, import.meta.url));

const UI = { title: 'Chercher', panel: 'ui/panel.html' };
const PANEL: Entries = [
  ['ui/panel.html', '<!doctype html><script src="panel.js"></script>'],
  ['ui/panel.js', 'fetch("../runtime/search")'],
  ['ui/sous/style.css', 'a{}'],
  ['ui/notes.txt', 'x'],
  ['ui/.cache.json', '{}'],
  ['uivoisin/a.js', 'x'],
];

/** `body` : code de `routes(router, ctx)`. */
const withRoutes = (body: string, before = '') => `${before}\nexport default { start() {}, routes(router, ctx) { ${body} } };`;

describe('Modules : routes et panneau', () => {
  let context: TestContext;
  let admin: ApiClient;
  const folders: string[] = [];

  async function setUp(env: Record<string, string> = { MODULES_ENABLED: 'true' }, moduleTimings = {}): Promise<void> {
    context = await createTestContext(env, { moduleTimings: { stopMs: 100, startMs: 1_000, minuteMs: 20, ...moduleTimings } });
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
  }

  afterEach(async () => {
    await context.close();
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  function install(archive: Buffer) {
    const form = new FormData();
    form.append('password', ADMIN_PASSWORD);
    form.append('file', new Blob([archive]), 'module.zip');
    return admin.request('POST', '/api/modules', { form });
  }

  const patch = (json: unknown, id = 'essai') => admin.request('PATCH', `/api/modules/${id}`, { json });
  const view = async () => ((await admin.request('GET', '/api/modules')).body as { modules: ModuleView[] }).modules[0];
  const log = async (id = 'essai') => (await admin.request('GET', `/api/modules/${id}/log`)).body as ModuleLogEntry[];
  const get = (url: string) => admin.request('GET', `/api/modules/essai/${url}`);
  const post = (url: string, json?: unknown) => admin.request('POST', `/api/modules/essai/${url}`, json === undefined ? {} : { json });

  async function run(code: string, change: Record<string, unknown> = {}, extra: Entries = []): Promise<void> {
    const installed = await install(await moduleZip(code, { api: 2, ...change }, extra));
    expect(installed.status, JSON.stringify(installed.body)).toBe(201);
    expect((await patch({ enabled: true })).status).toBe(200);
  }

  /** Requête dont l'adresse part telle quelle : `fetch` résout « .. » de lui-même. */
  function raw(method: string, url: string, headers: Record<string, string> = {}, body?: string | Buffer) {
    return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const { hostname, port } = new URL(context.baseUrl);
      const sent = httpRequest({ hostname, port, method, path: url, headers: { cookie: admin.cookie, ...headers } }, (response) => {
        let text = '';
        response.on('data', (chunk) => (text += String(chunk)));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
      });
      sent.on('error', reject);
      sent.end(body);
    });
  }

  describe('requêtes et réponses', () => {
    it('GET : paramètres, valeurs de l’adresse et compte', async () => {
      await setUp();
      await run(
        withRoutes(`
          router.get('/livres/:id', (req) => ({ ...req, absent: req.query.constructor === undefined }));
          router.get('/', () => null);
          router.get('/rien', () => undefined);`),
      );
      const found = await get('runtime/livres/a%2Fb%20c?q=un&q=deux&vide=');
      expect(found).toMatchObject({
        status: 200,
        body: {
          method: 'GET',
          path: '/livres/a%2Fb%20c',
          params: { id: 'a/b c' },
          query: { q: 'un', vide: '' },
          body: null,
          user: { id: context.adminId, username: ADMIN_USER, role: 'admin' },
          absent: true,
        },
      });
      expect(found.headers.get('cache-control')).toBe('no-store');
      expect(found.headers.get('content-type')).toContain('application/json');
      expect(await get('runtime')).toMatchObject({ status: 200, body: null });
      const empty = await raw('GET', '/api/modules/essai/runtime/rien');
      expect(empty).toMatchObject({ status: 204, body: '' });
      expect(empty.headers['cache-control']).toBe('no-store');
    });

    it('POST : corps JSON, 64 Ko au plus, « null » s’il est vide', async () => {
      await setUp();
      await run(withRoutes(`router.post('/echo', async (req) => ({ body: req.body }));`));
      const url = '/api/modules/essai/runtime/echo';
      const json = { 'content-type': 'application/json' };
      expect(await post('runtime/echo', { id: 'é' })).toMatchObject({ status: 200, body: { body: { id: 'é' } } });
      expect((await post('runtime/echo')).body).toEqual({ body: null });
      expect((await raw('POST', url, { ...json, 'content-length': '0' })).body).toBe('{"body":null}');
      const text = 'x'.repeat(64 * 1024 - 2);
      expect((await raw('POST', url, json, `"${text}"`)).status).toBe(200);
      expect((await raw('POST', url, json, `"${text}x"`)).status).toBe(413);
      expect((await raw('POST', url, { 'content-type': 'text/plain' }, '{}')).status).toBe(415);
      expect((await raw('POST', url, {}, '{}')).status).toBe(415);
      expect((await raw('POST', url, json, '{')).status).toBe(400);
      expect((await raw('POST', url, { ...json, 'content-encoding': 'inconnu' }, '{}')).status).toBe(415);
    });

    it('erreurs : statut choisi par le module, sinon 500 et pile au journal, sans secret', async () => {
      await setUp();
      const settings = [{ key: 'token', label: 'Jeton', type: 'secret' }];
      await run(
        withRoutes(`
          router.get('/theiere', () => { throw Object.assign(new Error('théière ' + ctx.settings.token), { status: 418 }); });
          router.get('/panne', async function gestionnaire() { throw new Error('détail interne ' + ctx.settings.token); });
          router.get('/bizarre', () => { throw Object.assign(new Error('x'), { status: 200 }); });
          router.get('/vide', () => { throw null; });
          router.get('/cycle', () => { const a = {}; a.a = a; return a; });
          router.get('/fonction', () => () => {});
          router.get('/livre', () => ctx.addBook({ path: ctx.tmpDir + '/x', name: 'x' }));`),
        { settings },
      );
      await patch({ settings: { token: 'tres-secret' } });
      expect(await get('runtime/theiere')).toMatchObject({ status: 418, body: { error: 'théière •••' } });
      expect((await log()).some(({ code }) => code === 'request_failed')).toBe(false);
      for (const route of ['panne', 'bizarre', 'vide', 'cycle', 'fonction', 'livre']) {
        const failed = await get(`runtime/${route}`);
        expect(failed.status, route).toBe(500);
        expect((failed.body as { error: string }).error).toContain('Le module a rencontré une erreur');
        expect(failed.headers.get('cache-control')).toBe('no-store');
      }
      const failures = (await log()).filter(({ code }) => code === 'request_failed').map(({ message }) => message);
      expect(failures).toHaveLength(6);
      expect(failures.at(-1)).toMatch(/^GET \/panne : Error: détail interne •••\s+at .*gestionnaire/);
      expect(await view()).toMatchObject({ state: 'running', last_run: null });
    });

    it('404 et 405', async () => {
      await setUp();
      await run(withRoutes(`router.get('/a', () => 1); router.post('/a', () => 2); router.get('/b/:x', () => 3);`));
      for (const url of ['runtime/inconnu', 'runtime/a/', 'runtime/b', 'runtime/b/', 'runtime/A', 'runtime/b/%zz', 'autre']) {
        expect((await get(url)).status, url).toBe(404);
      }
      const refused = await admin.request('DELETE', '/api/modules/essai/runtime/a');
      expect(refused.status).toBe(405);
      expect(refused.headers.get('allow')).toBe('GET, POST');
      const posted = await post('runtime/b/1');
      expect(posted.status).toBe(405);
      expect(posted.headers.get('allow')).toBe('GET');
    });
  });

  describe('délais et verrou', () => {
    /** `/attendre` finit quand `/liberer` est appelé. */
    const WAITING = withRoutes(
      `
      router.post('/attendre', () => new Promise((resolve, reject) => { release = resolve; fail = reject; }));
      router.post('/vite', () => 'fait');
      router.get('/attendre', () => new Promise(() => {}));
      router.get('/liberer', () => { release('fini'); });
      router.get('/echouer', () => { fail(Object.assign(new Error('trop tard'), { status: 422 })); });`,
      'let release, fail;',
    );

    it('504 au-delà du délai ; un POST garde le verrou jusqu’à sa fin réelle', async () => {
      await setUp(undefined, { getMs: 60, postMs: 120 });
      await run(WAITING);
      expect((await get('runtime/attendre')).status).toBe(504);
      const pending = post('runtime/attendre');
      await vi.waitFor(async () => expect((await post('runtime/vite')).status).toBe(429));
      expect((await post('runtime/vite')).headers.get('retry-after')).toBe('5');
      expect((await pending).status).toBe(504);
      expect((await post('runtime/vite')).status).toBe(429);
      expect((await get('runtime/liberer')).status).toBe(204);
      expect(await post('runtime/vite')).toMatchObject({ status: 200, body: 'fait' });
      // Échec après le 504 : personne ne l'attend plus, le journal le garde.
      expect((await post('runtime/attendre')).status).toBe(504);
      await get('runtime/echouer');
      expect((await log())[0]).toMatchObject({ code: 'request_failed', message: 'POST /attendre : trop tard' });
      expect((await post('runtime/vite')).status).toBe(200);
    });

    it('la réponse d’un POST arrive au client qui l’attend, et un corps refusé ne prend pas le verrou', async () => {
      await setUp();
      await run(WAITING);
      const pending = post('runtime/attendre');
      await vi.waitFor(async () => expect((await post('runtime/vite')).status).toBe(429));
      await get('runtime/liberer');
      expect(await pending).toMatchObject({ status: 200, body: 'fini' });
      expect((await raw('POST', '/api/modules/essai/runtime/vite', { 'content-type': 'text/plain' }, 'x')).status).toBe(415);
      expect((await post('runtime/vite')).status).toBe(200);
    });

    it('la désactivation libère le verrou et le client, et rend l’ancien routeur injoignable', async () => {
      await setUp();
      await run(withRoutes(`count += 1; const mine = count; router.get('/n', () => mine); router.post('/bloque', () => new Promise(() => {})); router.post('/vite', () => mine);`, 'let count = 0;'));
      expect((await get('runtime/n')).body).toBe(1);
      const stuck = post('runtime/bloque');
      await vi.waitFor(async () => expect((await post('runtime/vite')).status).toBe(429));
      await patch({ enabled: false });
      expect((await stuck).status).toBe(409);
      expect((await get('runtime/n')).status).toBe(409);
      expect((await post('runtime/vite')).status).toBe(409);
      await patch({ enabled: true });
      expect((await get('runtime/n')).body).toBe(2);
      expect((await post('runtime/vite')).body).toBe(2);
    });

    it('un traitement qui survit à son instance n’efface pas le témoin de la suivante', async () => {
      await setUp();
      const releases: Array<() => void> = [];
      Object.assign(globalThis, { releases });
      await run(withRoutes(`router.post('/attendre', () => new Promise((resolve) => globalThis.releases.push(resolve))); router.post('/vite', () => 1);`));
      const old = post('runtime/attendre');
      await vi.waitFor(async () => expect((await post('runtime/vite')).status).toBe(429));
      const guard = () => (context.db.prepare('SELECT guard FROM modules').get() as { guard: string | null }).guard;
      await patch({ enabled: false });
      await old;
      expect(guard()).toBeNull();
      await patch({ enabled: true });
      const current = post('runtime/attendre');
      await vi.waitFor(async () => expect((await post('runtime/vite')).status).toBe(429));
      expect(guard()).toBe('busy');
      releases[0]!();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(guard()).toBe('busy');
      releases[1]!();
      expect((await current).status).toBe(204);
    });
  });

  describe('déclaration des routes', () => {
    it.each([
      ['sans barre', "router.get('a', () => 1)"],
      ['segment vide', "router.get('/a//b', () => 1)"],
      ['barre finale', "router.get('/a/', () => 1)"],
      ['remontée', "router.get('/a/../b', () => 1)"],
      ['paramètre sans nom', "router.get('/:', () => 1)"],
      ['paramètre en double', "router.get('/:a/:a', () => 1)"],
      ['doublon', "router.get('/a/:x', () => 1); router.get('/a/:y', () => 1)"],
      ['sans fonction', "router.get('/a')"],
      ['pas un texte', 'router.get(null, () => 1)'],
      ['erreur', "throw new Error('raté')"],
      ['promesse refusée', "return Promise.reject(new Error('raté'))"],
      ['sans fin', 'return new Promise(() => {})'],
    ])('une erreur empêche le démarrage, après l’arrêt du module et sans lancer ses tâches : %s', async (_label, body) => {
      await setUp(undefined, { startMs: 200 });
      await run(`export default {
        start(ctx) { this.ctx = ctx; ctx.every(5, () => ctx.log('tâche')); },
        routes(router) { ${body}; },
        stop() { this.ctx.log('refermé'); },
      };`);
      expect(await view()).toMatchObject({ state: 'failed', problem: { code: 'start_failed' } });
      const messages = (await log()).map(({ message }) => message);
      expect(messages).toContain('refermé');
      expect(messages).not.toContain('tâche');
      expect((await get('runtime/a')).status).toBe(409);
    });
  });

  describe('disponibilité et droits', () => {
    it('modules coupés sur le serveur : 403', async () => {
      await setUp({});
      for (const url of ['runtime/a', 'panel', 'panel/']) expect((await get(url)).status).toBe(403);
    });

    it('404 si inconnu, 409 si non démarré', async () => {
      await setUp();
      expect((await get('runtime/a')).status).toBe(404);
      expect((await get('panel/')).status).toBe(404);
      await install(await moduleZip(withRoutes("router.get('/a', () => 1)"), { api: 2, ui: UI }, PANEL));
      for (const url of ['runtime/a', 'panel', 'panel/', 'panel/panel.js']) expect((await get(url)).status, url).toBe(409);
      expect(await view()).toMatchObject({ ui: { title: 'Chercher' } });
      expect(JSON.stringify(await view())).not.toContain('panel.html');
    });

    it('api 1 : ni routes ni panneau, et « ui » ignoré même faux', async () => {
      await setUp();
      await run(withRoutes("ctx.log('appelé'); router.get('/a', () => 1)"), { api: 1, ui: { title: '' } });
      expect(await view()).toMatchObject({ state: 'running', ui: null });
      for (const url of ['runtime/a', 'panel', 'panel/']) expect((await get(url)).status, url).toBe(404);
      expect(JSON.stringify(await log())).not.toContain('appelé');
    });

    it('un module installé avant la version 1.4.0 continue sans réinstallation', async () => {
      await setUp();
      await run(withRoutes("router.get('/a', () => 1)"), { api: 1 });
      context.db.exec("UPDATE modules SET manifest_json = json_remove(manifest_json, '$.api')");
      expect((await patch({ enabled: false })).status).toBe(200);
      expect(await patch({ enabled: true })).toMatchObject({ body: { state: 'running', ui: null } });
      expect((await get('runtime/a')).status).toBe(404);
    });

    it('api 2 sans panneau ni routes', async () => {
      await setUp();
      await run(IDLE);
      expect(await view()).toMatchObject({ state: 'running', ui: null });
      for (const url of ['runtime/a', 'panel', 'panel/']) expect((await get(url)).status, url).toBe(404);
    });

    it('réservé aux administrateurs, avant de lire le corps', async () => {
      await setUp();
      await run(withRoutes("router.get('/a', () => 1); router.post('/a', () => 1)"), { ui: UI }, PANEL);
      const member = new ApiClient(context.baseUrl);
      await member.login(MEMBER_USER, MEMBER_PASSWORD);
      for (const [client, status] of [[member, 403], [new ApiClient(context.baseUrl), 401]] as const) {
        for (const url of ['runtime/a', 'panel', 'panel/', 'panel/panel.js']) {
          expect((await client.request('GET', `/api/modules/essai/${url}`)).status, url).toBe(status);
        }
        expect((await client.request('POST', '/api/modules/essai/runtime/a', { json: 'x'.repeat(200_000) })).status).toBe(status);
      }
      expect((await get('runtime/a')).status).toBe(200);
      context.db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(context.adminId);
      expect((await get('runtime/a')).status).toBe(403);
      expect((await get('panel/')).status).toBe(403);
    });
  });

  describe('panneau', () => {
    it.each<[string, Record<string, unknown>]>([
      ['à la racine', { panel: 'panel.html' }],
      ['autre extension', { panel: 'ui/panel.js' }],
      ['absent du zip', { panel: 'ui/absent.html' }],
      ['remontée', { panel: 'ui/../panel.html' }],
      ['dossier courant', { panel: './panel.html' }],
      ['absolu', { panel: '/ui/panel.html' }],
      ['Windows', { panel: 'ui\\panel.html' }],
      ['sans titre', { title: ' ' }],
      ['titre trop long', { title: 'a'.repeat(41) }],
    ])('manifeste refusé : %s', async (_label, change) => {
      await setUp();
      const refused = await install(await moduleZip(IDLE, { api: 2, ui: { ...UI, ...change } }, PANEL));
      expect(refused.status).toBe(422);
      expect(await view()).toBeUndefined();
      expect(readdirSync(context.config.modulesDir)).toEqual([]);
    });

    it('redirige vers la barre finale et sert ses fichiers avec leur propre politique', async () => {
      await setUp();
      await run(IDLE, { ui: UI }, PANEL);
      const redirected = await raw('GET', '/api/modules/essai/panel?lang=fr&theme=dark');
      expect(redirected).toMatchObject({ status: 308, headers: { location: '/api/modules/essai/panel/?lang=fr&theme=dark' } });
      const page = await raw('GET', '/api/modules/essai/panel/?lang=fr');
      expect(page.body).toContain('panel.js');
      expect(page).toMatchObject({
        status: 200,
        headers: {
          'content-type': expect.stringMatching(/^text\/html/),
          'cache-control': 'no-store',
          'x-frame-options': 'SAMEORIGIN',
          'x-content-type-options': 'nosniff',
          'content-security-policy':
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
        },
      });
      expect((await raw('GET', '/api/modules/essai/panel/panel.js')).headers['content-type']).toMatch(/javascript/);
      expect((await raw('GET', '/api/modules/essai/panel/sous/style.css')).status).toBe(200);
      const posted = await raw('POST', '/api/modules/essai/panel/');
      expect(posted).toMatchObject({ status: 405, headers: { allow: 'GET, HEAD' } });
      // Le reste de l'application garde sa politique, à `frame-src` près.
      const app = await raw('GET', '/api/modules');
      expect(app.headers['x-frame-options']).toBe('DENY');
      expect(app.headers['content-security-policy']).toBe(
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      );
      expect((await raw('GET', '/api/modules/essai/runtime/a')).headers['x-frame-options']).toBe('DENY');
    });

    it('ne sert rien d’autre que les fichiers prévus de son dossier', async () => {
      await setUp();
      await run(IDLE, { ui: UI }, PANEL);
      const home = path.join(context.config.modulesDir, 'essai');
      const code = path.join(home, readdirSync(home).find((name) => name.startsWith('code-'))!);
      symlinkSync('/etc/passwd', path.join(code, 'ui', 'dehors.json'));
      symlinkSync('panel.js', path.join(code, 'ui', 'dedans.js'));
      symlinkSync(path.join(code, 'uivoisin'), path.join(code, 'ui', 'dossier'));
      mkdirSync(path.join(code, 'ui', 'faux.js'));
      for (const name of [
        '../index.js',
        '%2e%2e/index.js',
        '..%2findex.js',
        '%2e%2e%2findex.js',
        '..%5cindex.js',
        'sous/../../index.js',
        '../uivoisin/a.js',
        '../elzevir-module.json',
        '%252e%252e/index.js',
        '/etc/passwd',
        '/panel.js',
        'sous',
        'sous/',
        'panel.js/',
        'notes.txt',
        '.cache.json',
        'dehors.json',
        'dedans.js',
        'dossier/a.js',
        'faux.js',
        'absent.js',
        'panel.js%00.html',
        '%zz.js',
        `${'a'.repeat(300)}.js`,
      ]) {
        const refused = await raw('GET', `/api/modules/essai/panel/${name}`);
        expect(refused.status, name).toBe(404);
        expect(refused.headers['x-frame-options']).toBe('SAMEORIGIN');
      }
      expect((await raw('GET', '/api/modules/essai/panel/panel.js')).status).toBe(200);
    });

    it('fonctionne dans un dossier de données caché', async () => {
      const parent = mkdtempSync(path.join(tmpdir(), 'elzevir-cache-'));
      folders.push(parent);
      await setUp({ MODULES_ENABLED: 'true', DATA_DIR: path.join(parent, '.elzevir') });
      await run(IDLE, { ui: UI }, PANEL);
      expect((await get('panel/')).status).toBe(200);
    });
  });

  /** Fichiers d'un exemple, tels que la commande de son README les met dans le zip. */
  const pack = (name: string, files: string[]) => zip(files.map((file): [string, Buffer] => [file, readFileSync(path.join(example(name), file))]));

  it('exemple « book-provider » : cherche, ajoute, puis reconnaît le livre', async () => {
    await setUp();
    expect((await install(await pack('book-provider', ['elzevir-module.json', 'index.js', 'ui/panel.html', 'ui/panel.js', 'ui/panel.css']))).status).toBe(201);
    await patch({ enabled: true, user_id: context.memberId }, 'book-provider');
    const url = '/api/modules/book-provider/runtime';
    const all = (await admin.request('GET', `${url}/search`)).body as { results: Array<{ id: string; title: string; cover: string }> };
    expect(all.results).toHaveLength(3);
    expect(all.results.every(({ cover }) => cover.startsWith('data:image/svg+xml;base64,'))).toBe(true);
    expect((await admin.request('GET', `${url}/search?q=VENT`)).body).toMatchObject({ results: [{ id: 'horloge' }] });
    for (const { id } of all.results) {
      expect(await admin.request('POST', `${url}/add`, { json: { id } })).toMatchObject({ status: 200, body: { status: 'added' } });
    }
    expect((await admin.request('POST', `${url}/add`, { json: { id: 'phare' } })).body).toMatchObject({ status: 'present' });
    expect(await admin.request('POST', `${url}/add`)).toMatchObject({ status: 404, body: { error: 'Livre inconnu.' } });
    const { items } = context.books.list(context.memberId, { page: 1, perPage: 10 });
    expect(items.map(({ title }) => title).sort()).toEqual(all.results.map(({ title }) => title).sort());
    expect(context.books.list(context.adminId, { page: 1, perPage: 10 }).total).toBe(0);
    expect(readdirSync(path.join(context.config.modulesDir, 'book-provider', 'tmp'))).toEqual([]);
    expect((await admin.request('GET', '/api/modules/book-provider/panel/panel.css')).status).toBe(200);
  });

  it('exemple « import-dossier » (api 1) : s’installe, démarre et dépose toujours', async () => {
    await setUp();
    const folder = mkdtempSync(path.join(tmpdir(), 'elzevir-depot-'));
    folders.push(folder);
    writeFileSync(path.join(folder, 'Un.epub'), await buildEpub({ title: 'Un' }));
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(path.join(folder, 'Un.epub'), old, old);
    expect((await install(await pack('import-dossier', ['elzevir-module.json', 'index.js']))).status).toBe(201);
    expect(await patch({ enabled: true, settings: { path: folder } }, 'import-dossier')).toMatchObject({ body: { state: 'running', ui: null } });
    await vi.waitFor(() => expect(context.books.list(context.adminId, { page: 1, perPage: 10 }).total).toBe(1), { timeout: 5_000 });
  });
});

it('la première route déclarée qui convient l’emporte ; plus de déclaration ensuite', () => {
  const table = new RouteTable();
  const [first, second] = [() => 1, () => 2];
  table.router.get('/a', first);
  table.router.get('/:x', second);
  expect(table.match('GET', '/a')).toMatchObject({ handler: first });
  expect(table.match('GET', '/b')).toMatchObject({ handler: second, params: { x: 'b' } });
  table.close();
  expect(() => table.router.get('/c', first)).toThrow();
});

/** `web/` n'a pas de vitest : son code pur est vérifié d'ici. */
describe('Panneau d’un module, côté web', async () => {
  const file = fileURLToPath(new URL('../../web/src/modulePanel.ts', import.meta.url));
  const web = (await import(pathToFileURL(file).href)) as {
    modulePanelUrl(id: string, language: string, theme: string): string;
    canOpenPanel(module: { ui: { title: string } | null; state: string }): boolean;
    menuEntries(
      modules: Array<{ id: string; name: string; state: string; ui: { title: string } | null; menu: { shown: boolean; label: string } }>,
      language: string,
    ): Array<{ id: string; label: string }>;
    isReloadRequest(event: { origin: string; source: unknown; data: unknown }, origin: string, frame: unknown): boolean;
  };

  it('encode l’identifiant et garde la barre finale', () => {
    expect(web.modulePanelUrl('book-provider', 'fr', 'dark')).toBe('/api/modules/book-provider/panel/?lang=fr&theme=dark');
    expect(web.modulePanelUrl('../a?b', 'pt-BR', 'light')).toBe('/api/modules/..%2Fa%3Fb/panel/?lang=pt-BR&theme=light');
  });

  it('n’ouvre que le panneau d’un module démarré', () => {
    const ui = { title: 'Chercher' };
    expect(web.canOpenPanel({ ui, state: 'running' })).toBe(true);
    for (const module of [{ ui: null, state: 'running' }, { ui, state: 'failed' }, { ui, state: 'disabled' }]) {
      expect(web.canOpenPanel(module)).toBe(false);
    }
  });

  it('menu : modules choisis et démarrés, triés par libellé', () => {
    const module = (id: string, label: string, change = {}) => ({
      id,
      name: `Nom ${id}`,
      state: 'running',
      ui: { title: 'Panneau' },
      menu: { shown: true, label },
      ...change,
    });
    const modules = [
      module('z', 'Zèbre'),
      module('a', ''),
      module('b', 'été'),
      module('c', 'Etau'),
      module('cache', 'A', { menu: { shown: false, label: 'A' } }),
      module('echec', 'A', { state: 'failed' }),
      module('arrete', 'A', { state: 'disabled' }),
      module('sans-panneau', 'A', { ui: null }),
    ];
    expect(web.menuEntries(modules, 'fr')).toEqual([
      { id: 'c', label: 'Etau' },
      { id: 'b', label: 'été' },
      { id: 'a', label: 'Nom a' },
      { id: 'z', label: 'Zèbre' },
    ]);
    expect(web.menuEntries([], 'fr')).toEqual([]);
  });

  it('n’accepte un message que de sa propre origine et de son propre cadre', () => {
    const frame = {};
    const event = { origin: 'https://a.example', source: frame, data: { type: 'elzevir:reload' } };
    expect(web.isReloadRequest(event, 'https://a.example', frame)).toBe(true);
    expect(web.isReloadRequest(event, 'https://b.example', frame)).toBe(false);
    expect(web.isReloadRequest({ ...event, source: {} }, 'https://a.example', frame)).toBe(false);
    expect(web.isReloadRequest({ ...event, source: null }, 'https://a.example', null)).toBe(false);
    expect(web.isReloadRequest({ ...event, data: null }, 'https://a.example', frame)).toBe(false);
    expect(web.isReloadRequest({ ...event, data: { type: 'autre' } }, 'https://a.example', frame)).toBe(false);
  });
});
