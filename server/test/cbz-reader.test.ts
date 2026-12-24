import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { openPage } from '../src/cbz/pages.js';
import { md5String, partialMd5File } from '../src/epub/hash.js';
import { toDevicePage } from '../src/repos/progress.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { PNG_1X1, buildEpub } from './helpers/epub-fixture.js';

/** Images reconnaissables à leur contenu : la fin d'un PNG n'est pas vérifiée. */
const image = (label: string, size = 0) => Buffer.concat([PNG_1X1, Buffer.from(label), size > 0 ? randomBytes(size) : Buffer.alloc(0)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);

function zip(entries: Array<[name: string, content: Buffer, compress: boolean]>): Promise<Buffer> {
  const archive = new ZipFile();
  for (const [name, content, compress] of entries) archive.addBuffer(content, name, { compress });
  archive.end();
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
}

describe('Bandes dessinées CBZ : lecture dans le navigateur', () => {
  const page1 = image('un');
  const page2 = image('deux', 3 * 1024 * 1024);
  let context: TestContext;
  let member: ApiClient;
  let admin: ApiClient;
  let id: number;
  let epubId: number;

  beforeAll(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    const comic = await zip([
      ['10.png', Buffer.from('<svg onload="alert(1)"/>'), true],
      ['2.png', page2, true],
      ['3.png', JPEG, false],
      ['1.png', page1, false],
      ['__MACOSX/._1.png', page1, false],
    ]);
    id = ((await member.upload(comic, 'essai.cbz')).body as { id: number }).id;
    epubId = ((await member.upload(await buildEpub({ title: 'Roman' }))).body as { id: number }).id;
  });

  afterAll(async () => {
    await context.close();
  });

  const get = (url: string, client: ApiClient | null = member, headers: Record<string, string> = {}, method = 'GET') =>
    fetch(`${context.baseUrl}/api/books/${url}`, { method, headers: { ...(client ? { cookie: client.cookie } : {}), ...headers } });
  const body = async (response: Response) => Buffer.from(await response.arrayBuffer());
  const book = () => context.books.findById(context.memberId, id)!;

  it('sert les pages une à une, en ordre naturel, compressées ou non', async () => {
    expect(await (await get(`${id}/pages`)).json()).toEqual({ count: 4 });
    expect((await body(await get(`${id}/pages/1`))).equals(page1)).toBe(true);
    const second = await get(`${id}/pages/2`);
    expect(second.headers.get('content-length')).toBe(String(page2.length));
    expect((await body(second)).equals(page2)).toBe(true);
  });

  it('donne le type du contenu, avec des en-têtes sûrs, et refuse ce qui n’est pas une image', async () => {
    const page = await get(`${id}/pages/3`);
    expect(Object.fromEntries(page.headers)).toMatchObject({
      'content-type': 'image/jpeg',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'private, no-cache',
    });
    const hostile = await get(`${id}/pages/4`);
    expect(hostile.status).toBe(422);
    expect(hostile.headers.get('content-type')).toContain('application/json');
  });

  it('suit les droits du fichier', async () => {
    for (const url of [`${id}/pages`, `${id}/pages/1`]) {
      expect((await get(url, null)).status).toBe(401);
      expect((await get(url, admin)).status).toBe(404);
    }
    for (const url of [`${id}/pages/0`, `${id}/pages/5`, `${id}/pages/x`, `${id}/pages/1e0`, `${epubId}/pages`, `${epubId}/pages/1`]) {
      expect((await get(url)).status, url).toBe(404);
    }
    // Même avec l'empreinte d'une page déjà reçue.
    const etag = (await get(`${id}/pages/1`)).headers.get('etag')!;
    expect((await get(`${id}/pages/1`, admin, { 'if-none-match': etag })).status).toBe(404);
  });

  it('ne renvoie pas une page déjà connue, même après une correction de la fiche', async () => {
    const etag = (await get(`${id}/pages/1`)).headers.get('etag')!;
    expect((await member.request('PATCH', `/api/books/${id}`, { json: { title: 'Corrigé' } })).status).toBe(200);
    expect((await get(`${id}/pages/1`, member, { 'if-none-match': etag })).status).toBe(304);
    const head = await get(`${id}/pages/2`, member, {}, 'HEAD');
    expect(head.headers.get('content-length')).toBe(String(page2.length));
  });

  it('lit une page pendant que la fiche est corrigée', async () => {
    const page = await openPage(context.books, context.config.booksDir, book(), 2);
    const chunks: Buffer[] = [];
    let edits = 0;
    for await (const chunk of page.stream) {
      chunks.push(chunk as Buffer);
      if (edits >= 3) continue;
      edits += 1;
      expect((await member.request('PATCH', `/api/books/${id}`, { json: { title: `Titre ${edits}`, description: 'x'.repeat(edits * 5_000) } })).status).toBe(200);
      expect((await body(await get(`${id}/pages/1`))).equals(page1)).toBe(true);
    }
    expect(edits).toBe(3);
    expect(Buffer.concat(chunks).equals(page2)).toBe(true);
  });

  it('lit les pages malgré une écriture interrompue', async () => {
    const file = path.join(context.config.booksDir, book().file_path);
    const before = readFileSync(file);
    appendFileSync(file, 'écriture inachevée');
    expect((await body(await get(`${id}/pages/1`))).equals(page1)).toBe(true);
    writeFileSync(file, before);
  });

  it('ferme le fichier quand la lecture est abandonnée', async () => {
    const open = () => context.books.findById(context.memberId, id)!;
    const page = await openPage(context.books, context.config.booksDir, open(), 2);
    const closed = new Promise((resolve) => page.stream.once('close', resolve));
    page.stream.destroy();
    await closed;
    if (process.platform !== 'linux') return;
    const target = path.join(context.config.booksDir, open().file_path);
    const opened = () =>
      readdirSync('/proc/self/fd').filter((fd) => {
        try {
          return readlinkSync(`/proc/self/fd/${fd}`) === target;
        } catch {
          return false;
        }
      });
    await vi.waitFor(() => expect(opened()).toEqual([]));
  });

  describe('progression partagée', () => {
    let document: string;

    beforeEach(async () => {
      context.db.exec('DELETE FROM web_progress; DELETE FROM kosync_progress');
      document = await partialMd5File(path.join(context.config.booksDir, book().file_path));
    });

    const headers = { 'x-auth-user': MEMBER_USER, 'x-auth-key': md5String(MEMBER_PASSWORD), 'x-forwarded-proto': 'https', 'content-type': 'application/json' };
    const push = async (progress: string, percentage: number, target = document) => {
      const response = await fetch(`${context.baseUrl}/syncs/progress`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ document: target, progress, percentage, device: 'Liseuse', device_id: 'A1' }),
      });
      expect(response.status).toBe(200);
    };
    const pull = async (target = document) => (await (await fetch(`${context.baseUrl}/syncs/progress/${target}`, { headers })).json()) as Record<string, unknown>;
    const read = (page: number, pages: number) => member.request('PUT', `/api/books/${id}/progress`, { json: { locator: { page, pages } } });
    const age = (table: 'web_progress' | 'kosync_progress') => context.db.exec(`UPDATE ${table} SET updated_at = updated_at - 60`);

    it('donne au lecteur web la page de la liseuse', async () => {
      await push('30', 0.184);
      expect((await member.request('GET', `/api/books/${id}/progress`)).body).toMatchObject({ web: null, device: { page: 30, percentage: 0.184, device: 'Liseuse' } });
    });

    it('donne à la liseuse la page du lecteur web, si elle est plus récente', async () => {
      await push('1', 0.25);
      age('kosync_progress');
      expect((await read(3, 4)).status).toBe(200);
      expect(await pull()).toMatchObject({ document, progress: '3', percentage: 0.75, device: 'Web', device_id: 'elzevir-web' });
      age('web_progress');
      age('web_progress');
      expect(await pull()).toMatchObject({ progress: '1', device: 'Liseuse', device_id: 'A1' });
    });

    it('la donne aussi à une liseuse qui n’a encore rien envoyé', async () => {
      await read(2, 4);
      expect(await pull()).toMatchObject({ progress: '2', percentage: 0.5 });
      expect((await member.request('GET', `/api/books/${id}`)).body).toMatchObject({ status: 'reading', progress: { percentage: 0.5, device: 'Web' } });
    });

    it('refuse une position impossible ou d’un autre format', async () => {
      expect((await read(5, 4)).status).toBe(400);
      expect((await read(0, 4)).status).toBe(400);
      const epub = { percentage: 0.4, locator: { href: 'c1.xhtml', progression: 0.5, cfi: 'epubcfi(/6/4)' } };
      expect((await member.request('PUT', `/api/books/${id}/progress`, { json: epub })).status).toBe(400);
      expect((await member.request('PUT', `/api/books/${epubId}/progress`, { json: { locator: { page: 1, pages: 2 } } })).status).toBe(400);
      expect((await admin.request('PUT', `/api/books/${id}/progress`, { json: { locator: { page: 1, pages: 4 } } })).status).toBe(404);
    });

    it('ne transmet toujours pas à la liseuse la position dans un EPUB', async () => {
      const epub = await partialMd5File(path.join(context.config.booksDir, context.books.findById(context.memberId, epubId)!.file_path));
      const position = { percentage: 0.4, locator: { href: 'c1.xhtml', progression: 0.5, cfi: 'epubcfi(/6/4)' } };
      expect((await member.request('PUT', `/api/books/${epubId}/progress`, { json: position })).status).toBe(200);
      expect(await pull(epub)).toEqual({});
    });

    it('convertit la page quand la liseuse en compte un autre nombre', () => {
      const web = { page: 82, pages: 163 };
      expect(toDevicePage(web, undefined)).toBe(82);
      expect(toDevicePage(web, { progress: '30', percentage: 0.184 })).toBe(82);
      expect(toDevicePage(web, { progress: '60', percentage: 0.184 })).toBe(164);
      expect(toDevicePage(web, { progress: '/body/DocFragment[2]', percentage: 0.2 })).toBe(82);
    });
  });
});

describe('fonctions du lecteur de bandes dessinées', () => {
  const load = (name: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/reader/${name}.ts`, import.meta.url))).href);
  let position: any, settings: any, cache: any; // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeAll(async () => {
    [position, settings, cache] = await Promise.all(['comicPosition', 'comicSettings', 'pageCache'].map(load));
  });

  it('reprend à la page de la liseuse ou du web, la plus récente', () => {
    const web = { percentage: 0.5, locator: { page: 80, pages: 163 }, updated_at: 10 };
    const device = { page: 30, percentage: 0.184, device: 'Liseuse', updated_at: 20 };
    expect(position.chooseComicStart({ web: null, device: null }, 163)).toEqual({ page: 1, device: null });
    expect(position.chooseComicStart({ web, device }, 163)).toEqual({ page: 30, device: { name: 'Liseuse', webPage: 80 } });
    expect(position.chooseComicStart({ web: { ...web, updated_at: 20 }, device }, 163)).toEqual({ page: 80, device: null });
    // Position venue du lecteur web, renvoyée telle quelle par la liseuse : rien à annoncer.
    expect(position.chooseComicStart({ web, device: { ...device, page: 80, percentage: 0.4907 } }, 163)).toEqual({ page: 80, device: null });
  });

  it('se fie au pourcentage quand les pages ne se comptent pas pareil', () => {
    for (let page = 1; page <= 163; page += 1) {
      expect(position.pageOnDevice({ page, percentage: Math.floor((page / 163) * 10_000) / 10_000 }, 163)).toBe(page);
    }
    expect(position.pageOnDevice({ page: 60, percentage: 0.184 }, 163)).toBe(30);
    expect(position.pageOnDevice({ page: null, percentage: 1 }, 163)).toBe(163);
    expect(position.pageOnDevice({ page: null, percentage: 0 }, 163)).toBe(1);
  });

  it('reconnaît un balayage et laisse au navigateur ses raccourcis', () => {
    expect([position.swipeSide(-80, 10), position.swipeSide(80, 10), position.swipeSide(-30, 0), position.swipeSide(80, 60)]).toEqual(['right', 'left', null, null]);
    const key = (name: string, extra = {}) => position.comicCommandForKey({ key: name, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });
    expect([key(' '), key(' ', { shiftKey: true }), key('End'), key('r', { ctrlKey: true }), key('x')]).toEqual(['forward', 'back', 'last', null, null]);
  });

  it('garde le sens choisi pour chaque livre', () => {
    let value = settings.parseComicSettings('{"fit":"x","directions":[[1,"rtl"],[2,"haut"],"y"]}');
    expect(value).toEqual({ fit: null, directions: [[1, 'rtl']] });
    for (let id = 1; id <= 250; id += 1) value = settings.withDirection(value, id, 'rtl');
    value = settings.withDirection(value, 250, 'ltr');
    expect(value.directions).toHaveLength(200);
    expect(value.directions.at(-1)).toEqual([250, 'ltr']);
    expect(settings.parseComicSettings('{')).toEqual({ fit: null, directions: [] });
  });

  it('ne garde que les pages voisines et libère les autres', async () => {
    const closed: string[] = [];
    const waiting = new Map<number, (url: string) => void>();
    const pages = new cache.PageCache({
      open: (page: number) => new Promise<string>((resolve) => waiting.set(page, resolve)),
      close: (url: string) => closed.push(url),
    });
    const first = pages.get(1);
    expect(pages.get(1)).toBe(first);
    waiting.get(1)!('p1');
    expect(await first).toBe('p1');
    const late = pages.get(9);
    pages.keep([2]);
    expect(closed).toEqual(['p1']);
    waiting.get(9)!('p9');
    await expect(late).rejects.toThrow();
    expect(closed).toEqual(['p1', 'p9']);
    expect(pages.peek(9)).toBeNull();
  });

  it('redemande une page qui a échoué', async () => {
    let calls = 0;
    const pages = new cache.PageCache({
      open: async () => {
        calls += 1;
        if (calls === 1) throw new Error('panne');
        return 'p';
      },
      close: () => undefined,
    });
    await expect(pages.get(1)).rejects.toThrow('panne');
    expect(await pages.get(1)).toBe('p');
  });
});
