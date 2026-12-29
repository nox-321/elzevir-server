import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readerPolicy, withNonce } from '../src/reader-page.js';
import { latestProgress } from '../src/repos/progress.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { partialOf } from './helpers/device.js';
import { buildEpub } from './helpers/epub-fixture.js';

const POSITION = { percentage: 0.4, locator: { href: 'c1.xhtml', progression: 0.5, cfi: 'epubcfi(/6/4!/4/2)' } };

describe('page et routes du lecteur', () => {
  let context: TestContext;
  let member: ApiClient;
  let admin: ApiClient;
  let bookId: number;

  beforeAll(async () => {
    const webDir = mkdtempSync(path.join(tmpdir(), 'elzevir-web-'));
    writeFileSync(path.join(webDir, 'index.html'), '<html></html>');
    writeFileSync(path.join(webDir, 'reader.html'), '<html><head><link rel="modulepreload" href="/a.js"><script src="/b.js"></script></head></html>');
    context = await createTestContext({ WEB_DIR: webDir });
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    const epub = await buildEpub({ title: 'Lecture', chapterText: 'reader-1' });
    bookId = ((await member.upload(epub)).body as { id: number }).id;
  });

  afterAll(async () => {
    await context.close();
  });

  it('sert la page avec une politique stricte et un nonce neuf', async () => {
    const [a, b] = await Promise.all([1, 2].map(() => fetch(`${context.baseUrl}/books/${bookId}/read`)));
    const policy = a!.headers.get('content-security-policy')!;
    expect(a!.headers.get('cache-control')).toBe('no-store');
    expect(policy).not.toBe(b!.headers.get('content-security-policy'));
    const nonce = /script-src 'nonce-([^']+)'/.exec(policy)![1]!;
    const html = await a!.text();
    expect(html.match(new RegExp(`nonce="${nonce.replace(/[+/]/g, '\\$&')}"`, 'g'))).toHaveLength(2);
  });

  it('rend le fichier identique, au propriétaire seulement', async () => {
    const get = (client: ApiClient) => fetch(`${context.baseUrl}/api/books/${bookId}/file`, { headers: { cookie: client.cookie! } });
    const own = await get(member);
    expect(own.headers.get('x-content-type-options')).toBe('nosniff');
    expect(own.headers.get('content-disposition')).toBe('attachment');
    const { file_path } = context.books.findById(context.memberId, bookId)!;
    expect(Buffer.from(await own.arrayBuffer()).equals(readFileSync(path.join(context.config.booksDir, file_path)))).toBe(true);
    expect((await get(admin)).status).toBe(404);
    expect((await fetch(`${context.baseUrl}/api/books/${bookId}/file`)).status).toBe(401);
  });

  it('enregistre la position, cloisonnée, sans la transmettre à la liseuse', async () => {
    const url = `/api/books/${bookId}/progress`;
    expect((await member.request('PUT', url, { json: { ...POSITION, percentage: 2 } })).status).toBe(400);
    expect((await admin.request('PUT', url, { json: POSITION })).status).toBe(404);
    expect((await admin.request('GET', url)).status).toBe(404);
    expect((await member.request('PUT', url, { json: POSITION })).status).toBe(200);
    expect((await member.request('GET', url)).body).toMatchObject({ web: { percentage: 0.4 }, device: null });
    const { n } = context.db.prepare('SELECT COUNT(*) AS n FROM progress').get() as { n: number };
    expect(n).toBe(0);
    expect((await member.request('GET', `/api/books/${bookId}`)).body).toMatchObject({ status: 'reading' });
  });

  it('position prise hors ligne : datée de la lecture, elle ne passe devant rien de plus récent', async () => {
    const url = `/api/books/${bookId}/progress`;
    const put = (percentage: number, age?: number) => member.request('PUT', url, { json: { ...POSITION, percentage, ...(age !== undefined && { age }) } });
    const state = async () => (await member.request('GET', url)).body as { web: { percentage: number; updated_at: number }; device: { percentage: number; updated_at: number } | null };
    const now = Math.floor(Date.now() / 1000);
    context.db.prepare('UPDATE web_progress SET updated_at = ?').run(now - 7_200);
    // La liseuse a avancé il y a une demi-heure ; la lecture hors ligne date d'une heure.
    context.db
      .prepare("INSERT INTO kosync_progress (user_id, document, progress, percentage, device, device_id, updated_at) VALUES (?, ?, '/body/DocFragment[2]/body/p[1].0', 0.7, 'Liseuse', 'A', ?)")
      .run(context.memberId, partialOf(context, bookId), now - 1_800);
    expect((await put(0.5, 3_600)).status).toBe(200);
    const late = await state();
    expect(late).toMatchObject({ web: { percentage: 0.5 }, device: { percentage: 0.7 } });
    expect(Math.abs(late.web.updated_at - (now - 3_600))).toBeLessThan(5);
    expect((await member.request('GET', `/api/books/${bookId}`)).body).toMatchObject({ progress: { percentage: 0.7, device: 'Liseuse' } });
    // Un autre navigateur a enregistré une position depuis : celle-ci reste.
    expect((await put(0.2, 5_000)).status).toBe(200);
    expect((await state()).web.percentage).toBe(0.5);
    // Prise après la liseuse, elle l'emporte.
    await put(0.8, 60);
    expect((await member.request('GET', `/api/books/${bookId}`)).body).toMatchObject({ progress: { percentage: 0.8, device: 'Web' } });
    for (const age of [-1, 1.5, 1e12]) expect((await put(0.3, age)).status).toBe(400);
  });
});

describe('fonctions du lecteur', () => {
  const load = (name: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/reader/${name}.ts`, import.meta.url))).href);
  let links: any, content: any, sandbox: any, position: any, settings: any, saver: any; // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeAll(async () => {
    [links, content, sandbox, position, settings, saver] = await Promise.all(
      ['links', 'content', 'sandbox', 'position', 'settings', 'progressSaver'].map(load),
    );
  });

  it('n’autorise que des scripts à nonce', () => {
    const script = readerPolicy('abc').split('; ').find((part) => part.startsWith('script-src'));
    expect(script).toBe("script-src 'nonce-abc'");
    expect(withNonce('<script></script><scripted>', 'n')).toBe('<script nonce="n"></script><scripted>');
  });

  it('neutralise les liens dangereux, même déguisés', () => {
    for (const href of ['javascript:alert(1)', ' JAVA\nscript:alert(1)', 'data:text/html,x', 'blob:http://x/1', 'file:///etc']) {
      expect(links.classifyHref(href).kind, href).toBe('blocked');
    }
    expect(links.classifyHref('//exemple.test/a').kind).toBe('external');
    expect(links.neutralizeHref('https://exemple.test/')).not.toMatch(/^https?:/);
    expect(links.readNeutralizedHref('elzevir-external:javascript%3Aalert(1)').kind).toBe('blocked');
    expect(links.isSafeResource('https://exemple.test/x.png')).toBe(false);
    expect(links.isSafeResource('data:text/html,x')).toBe(false);
  });

  it('retire le code et ne se fie pas au type annoncé', () => {
    expect(['script', 'IFRAME', 'animate'].every((name) => content.isRemovedElement(name))).toBe(true);
    expect(['onload', 'srcdoc', 'http-equiv'].every((name) => content.isRemovedAttribute(name))).toBe(true);
    expect(content.safeMediaType('application/javascript', false)).toBe('application/octet-stream');
    expect(content.safeMediaType('application/javascript', true)).toBe('application/xhtml+xml');
    expect(sandbox.restrictSandbox('allow-same-origin allow-scripts', false)).toBe('allow-same-origin');
  });

  it('reprend à la position la plus récente', () => {
    const web = { percentage: 0.4, locator: POSITION.locator, updated_at: 10 };
    const device = { percentage: 0.6, device: 'InkPad', updated_at: 20, progress: '', text: null };
    expect(position.chooseStart({ web, device }).kind).toBe('device');
    expect(position.chooseStart({ web: { ...web, updated_at: 30 }, device }).kind).toBe('locator');
    expect(position.chooseStart({ web: null, device: null }).kind).toBe('beginning');
    expect(latestProgress(device, web)?.device).toBe('InkPad');
    expect(latestProgress({ ...device, updated_at: 10 }, web)?.device).toBe('Web');
    expect(settings.parseSettings('{"fontSize":999,"flow":"x"}')).toEqual({ fontSize: 100, flow: 'paginated' });
    expect(settings.parseSettings('{')).toEqual({ fontSize: 100, flow: 'paginated' });
  });

  it('regroupe les envois et garde la position après un échec', async () => {
    const sent: unknown[] = [];
    let fail = true;
    const errors: unknown[] = [];
    const queue = new saver.ProgressSaver({
      delay: 60_000,
      send: async (value: unknown) => {
        if (fail) throw new Error('panne');
        sent.push(value);
      },
      onError: (error: unknown) => errors.push(error),
    });
    queue.update('a');
    queue.update('b');
    queue.flush();
    await new Promise((resolve) => setImmediate(resolve));
    fail = false;
    queue.flush();
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toEqual(['b']);
    expect(errors).toHaveLength(2);
  });
});
