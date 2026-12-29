import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZipFile } from 'yazl';
import { hashPassword } from '../src/auth/password.js';
import { md5String } from '../src/epub/hash.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { FakeDevice, deviceId, partialOf } from './helpers/device.js';
import { PNG_1X1, buildEpub } from './helpers/epub-fixture.js';

const THIRD = 'voisin';
const THIRD_PASSWORD = 'encore une phrase de passe';

function comic(): Promise<Buffer> {
  const archive = new ZipFile();
  archive.addBuffer(PNG_1X1, '1.png');
  archive.end();
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => resolve(Buffer.concat(chunks)));
  });
}

interface Seat {
  name: string;
  client: ApiClient;
  device: FakeDevice;
}

describe('Partage avec des comptes choisis', () => {
  let context: TestContext;
  let admin: Seat;
  let member: Seat;
  let third: Seat;
  let ids: Record<string, number>;

  const seat = async (name: string, password: string, n: number): Promise<Seat> => {
    const client = new ApiClient(context.baseUrl);
    await client.login(name, password);
    return { name, client, device: await FakeDevice.pair(context, client, name, n) };
  };

  async function start(mode: 'private' | 'shared' = 'private'): Promise<void> {
    context = await createTestContext({ TRUST_PROXY: '1', LIBRARY_MODE: mode });
    admin = await seat(ADMIN_USER, ADMIN_PASSWORD, 1);
    context.users.create({ username: THIRD, passwordHash: await hashPassword(THIRD_PASSWORD), syncKeyMd5: md5String(THIRD_PASSWORD), role: 'member' });
    member = await seat(MEMBER_USER, MEMBER_PASSWORD, 2);
    third = await seat(THIRD, THIRD_PASSWORD, 3);
    ids = Object.fromEntries(
      context.db.prepare<[], { id: number; username: string }>('SELECT id, username FROM users').all().map(({ id, username }) => [username, id]),
    );
  }
  beforeEach(() => start());
  afterEach(() => context.close());

  const add = async (title: string, { client } = admin): Promise<number> =>
    ((await client.upload(await buildEpub({ title, chapterText: title, series: { name: 'Prêts', index: 1 } }), 'l.epub')).body as { id: number }).id;
  const share = (id: number, json: unknown, { client } = admin) => client.request('PATCH', `/api/books/${id}/share`, { json });
  const only = (...seats: Seat[]) => ({ users: seats.map(({ name }) => ids[name]!) });
  /** Entrée de ce compte pour le livre `id` de l'administrateur, visible ou non. */
  const entryOf = (id: number, { name }: Seat): number | undefined =>
    context.db
      .prepare<[number, number], number>('SELECT id FROM library_entries WHERE book_id = (SELECT book_id FROM library_entries WHERE id = ?) AND user_id = ?')
      .pluck()
      .get(id, ids[name]!);
  const titles = async ({ client }: Seat, query = ''): Promise<string[]> =>
    ((await client.request('GET', `/api/books${query}`)).body as { items: Array<{ title: string }> }).items.map(({ title }) => title).sort();

  /** Statuts de toutes les routes qui désignent un livre par son numéro. */
  async function byId({ client, device }: Seat, epub: number, cbz: number): Promise<Record<string, number>> {
    const shelf = ((await client.request('POST', '/api/shelves', { json: { name: `É${Math.random()}` } })).body as { id: number }).id;
    const web: Array<[string, string, unknown?]> = [
      ['GET', `/api/books/${epub}`],
      ['GET', `/api/books/${epub}/file`],
      ['GET', `/api/books/${epub}/cover`],
      ['GET', `/api/books/${cbz}/file`],
      ['GET', `/api/books/${cbz}/pages`],
      ['GET', `/api/books/${cbz}/pages/1`],
      ['GET', `/api/books/${epub}/progress`],
      ['PUT', `/api/books/${epub}/progress`, { percentage: 0.5, locator: { href: 'a.xhtml', progression: 0.5, cfi: 'epubcfi(/6/2)' } }],
      ['PATCH', `/api/books/${epub}/status`, { status: 'reading' }],
      ['PATCH', `/api/books/${epub}/sync`, { enabled: true }],
      ['PUT', `/api/books/${epub}/review`, { rating: 4 }],
      ['GET', `/api/books/${epub}/highlights`],
      ['POST', `/api/books/${epub}/highlights`, { cfi: 'epubcfi(/6/2)', pos0: '/body/DocFragment[1]/body/p[1]/text().0', pos1: '/body/DocFragment[1]/body/p[1]/text().7', section: 1, fraction: 0, text: 'Passage', note: null, color: 'yellow', chapter: null }],
      ['GET', `/api/annotations?book=${epub}`],
      ['GET', `/api/annotations/export?book=${epub}`],
      ['POST', `/api/shelves/${shelf}/books`, { book_id: epub }],
    ];
    const found: Record<string, number> = {};
    const name = (method: string, url: string) => `${method} ${url.replace(new RegExp(`\\b(${epub}|${cbz}|${shelf})\\b`, 'g'), ':id')}${url.includes(`/${cbz}/`) ? ' (cbz)' : ''}`;
    for (const [method, url, json] of web) {
      const response = await fetch(`${context.baseUrl}${url}`, {
        method,
        headers: { cookie: client.cookie, origin: context.baseUrl, ...(json !== undefined && { 'content-type': 'application/json' }) },
        ...(json !== undefined && { body: JSON.stringify(json) }),
      });
      found[name(method, url)] = response.status;
    }
    for (const [method, url] of [
      ['HEAD', `/opds/download/${epub}.epub`],
      ['GET', `/opds/cover/${epub}`],
      ['GET', `/opds/download/${epub}.epub`],
      ['GET', `/device/library/${epub}/cover`],
      ['PUT', `/device/library/${epub}/request`],
      ['DELETE', `/device/library/${epub}/request`],
    ] as const) {
      found[name(method, url)] = (await device.raw(method, url)).status;
    }
    await client.request('DELETE', `/api/shelves/${shelf}`);
    return found;
  }

  /** Ce que montrent les listes, sans désigner de livre. */
  async function listed({ client, device }: Seat, title: string): Promise<Record<string, boolean>> {
    const web = ['/api/books', '/api/books?share=received', '/api/books/tags', '/api/series', '/api/shelves', '/api/duplicates', '/api/trash', '/api/annotations', '/api/statistics', '/api/bulk-edit'];
    const device_ = ['/device/library', '/device/library/series', '/opds/recent', '/opds/series', '/opds/authors', '/opds/status/to_read', '/opds/status/reading', `/opds/search?q=${title.slice(0, -1)}`];
    const found: Record<string, boolean> = {};
    for (const url of web) found[url] = new RegExp(`${title}|Prêts`).test(JSON.stringify((await client.request('GET', url)).body));
    for (const url of device_) found[url] = new RegExp(`${title}|Prêts`).test(await (await device.raw('GET', url)).text());
    return found;
  }

  /** Ce que la liseuse apprend d'un fichier qu'elle a déjà : rien sur un livre que le compte ne voit pas. */
  async function byFile({ device }: Seat, partial: string) {
    const envelope = { format: 1, device_id: deviceId(device.n) };
    await device.inventory([partial]);
    return {
      positions: (await device.call<{ ignored: string[] }>('PUT', '/device/positions', { ...envelope, books: [{ book: partial, progress: '/body/DocFragment[1]/body/p[1].0', percentage: 0.1, text: 'Il était une fois' }] })).body.ignored,
      annotations: (await device.call<{ ignored: string[] }>('PUT', '/device/annotations', { ...envelope, books: [{ book: partial, state: '0'.repeat(32), annotations: [{ text: 'Passage' }] }] })).body.ignored,
      position: (await device.call<{ position: unknown }>('GET', `/device/positions/${partial}`)).body.position,
      highlights: (await device.call<{ books: unknown[] }>('GET', `/device/highlights?device_id=${deviceId(device.n)}`)).body.books.length,
    };
  }

  it('chaque route donne le livre aux comptes choisis, et à eux seuls ; le retrait vaut partout', async () => {
    const epub = await add('Phare');
    const cbz = ((await admin.client.upload(await comic(), 'Phare BD.cbz')).body as { id: number }).id;
    const partial = partialOf(context, epub);
    const setBoth = async (json: unknown) => {
      for (const id of [epub, cbz]) expect((await share(id, json)).status).toBe(200);
    };
    const hidden = async (viewer: Seat, entries: Array<[number, number]>) => {
      for (const [a, b] of entries) {
        const statuses = await byId(viewer, a, b);
        expect(statuses, viewer.name).toEqual(Object.fromEntries(Object.keys(statuses).map((key) => [key, 404])));
      }
      const lists = await listed(viewer, 'Phare');
      expect(lists, viewer.name).toEqual(Object.fromEntries(Object.keys(lists).map((key) => [key, false])));
    };

    await hidden(member, [[epub, cbz]]);
    await setBoth(only(member));
    const mine: [number, number] = [entryOf(epub, member)!, entryOf(cbz, member)!];
    const seen = await byId(member, ...mine);
    expect(Object.entries(seen).filter(([, status]) => status >= 300)).toEqual([]);
    expect(await listed(member, 'Phare')).toMatchObject({ '/api/books': true, '/api/books?share=received': true, '/device/library': true });
    // Son propre numéro n'ouvre rien à un autre, ni celui du détenteur.
    expect(entryOf(epub, third)).toBeUndefined();
    await hidden(third, [mine, [epub, cbz]]);
    expect(await byFile(member, partial)).toMatchObject({ positions: [], annotations: [], highlights: 1 });
    expect(await byFile(third, partial)).toMatchObject({ position: null, highlights: 0 });
    expect((await third.client.request('GET', '/api/annotations')).body).toMatchObject({ total: 0 });

    // D'un compte à l'autre, puis à personne, à tous, et à la corbeille.
    await setBoth(only(third));
    await hidden(member, [mine]);
    expect(await titles(third)).toHaveLength(2);
    await setBoth({ shared: false });
    await hidden(member, [mine]);
    await hidden(third, [[entryOf(epub, third)!, entryOf(cbz, third)!]]);
    await setBoth({ shared: true });
    expect([await titles(member), await titles(third)].map(({ length }) => length)).toEqual([2, 2]);
    await setBoth(only(member));
    for (const id of [epub, cbz]) expect((await admin.client.request('DELETE', `/api/books/${id}`)).status).toBe(204);
    await hidden(member, [mine]);
  }, 60_000);

  it('qui reçoit lit mais ne corrige, ne partage ni n’apprend rien de plus ; ses données l’attendent', async () => {
    const id = await add('Prêt');
    await share(id, only(member));
    const mine = entryOf(id, member)!;
    const call = async (method: string, url: string, json?: unknown) => (await member.client.request(method, url, { json })).status;
    expect(await call('PATCH', `/api/books/${mine}`, { title: 'X' })).toBe(403);
    expect(await call('DELETE', `/api/books/${mine}`)).toBe(403);
    expect(await call('GET', `/api/books/${mine}/share`)).toBe(403);
    expect((await share(mine, only(third), member)).status).toBe(403);
    expect((await share(mine, { shared: true }, member)).status).toBe(403);
    for (const target of [mine, id]) {
      await call('DELETE', '/api/bulk-edit');
      await call('POST', '/api/bulk-edit', { ids: [target], changes: { add_tags: ['X'] } });
      await expect.poll(async () => ((await member.client.request('GET', '/api/bulk-edit')).body as { edit: { state: string } | null }).edit?.state).not.toBe('running');
    }
    expect((await admin.client.request('GET', `/api/books/${id}`)).body).not.toMatchObject({ tags: expect.arrayContaining(['X']) as unknown });
    expect((await member.client.request('GET', `/api/books/${mine}`)).body).toMatchObject({ shared: false, shared_with: 0, can_share: false });

    await call('PATCH', `/api/books/${mine}/status`, { status: 'read' });
    await share(id, { shared: false });
    expect(await call('GET', `/api/books/${mine}`)).toBe(404);
    await share(id, only(member, third));
    expect((await member.client.request('GET', `/api/books/${mine}`)).body).toMatchObject({ status: 'read' });
  });

  it('le détenteur retrouve à qui il a partagé ; comptes inconnus ou soi-même refusés, sans rien changer', async () => {
    const id = await add('Prêt');
    const current = async () => (await admin.client.request('GET', `/api/books/${id}/share`)).body;
    expect(await current()).toEqual({ shared: false, users: [] });
    expect((await share(id, only(member, third))).body).toMatchObject({ shared: true, shared_with: 2 });
    const expected = { shared: true, users: [ids[MEMBER_USER], ids[THIRD]] };
    expect(await current()).toEqual(expected);
    expect(await titles(admin, '?share=given')).toEqual(['Prêt']);
    for (const users of [[ids[ADMIN_USER]], [ids[THIRD], 9_999]]) expect((await share(id, { users })).status).toBe(404);
    for (const json of [{ users: [] }, { users: [1], shared: true }, {}]) expect((await share(id, json)).status).toBe(400);
    expect(await current()).toEqual(expected);
    expect((await share(id, { shared: true })).body).toMatchObject({ shared: true, shared_with: 0 });
    expect(await current()).toEqual({ shared: true, users: [] });
    // Les comptes proposés : leur nom et rien d'autre.
    expect((await member.client.request('GET', '/api/share-accounts')).body).toEqual([
      { id: ids[ADMIN_USER], username: ADMIN_USER },
      { id: ids[THIRD], username: THIRD },
    ]);
    expect((await new ApiClient(context.baseUrl).request('GET', '/api/share-accounts')).status).toBe(401);
  });

  it('corbeille : le partage revient avec le livre restauré, pas avec un livre ajouté de nouveau', async () => {
    const id = await add('Prêt');
    await share(id, only(member));
    await admin.client.request('DELETE', `/api/books/${id}`);
    expect(await titles(member)).toEqual([]);
    await admin.client.request('POST', `/api/books/${id}/restore`);
    expect(await titles(member)).toEqual(['Prêt']);
    await admin.client.request('DELETE', `/api/books/${id}`);
    await add('Prêt');
    expect(await titles(member)).toEqual([]);
  });

  it('compte supprimé : ses livres repris gardent leur partage, et il n’est plus choisi nulle part', async () => {
    const theirs = await add('Du voisin', third);
    await share(theirs, only(member, admin), third);
    const mine = await add('À moi');
    await share(mine, only(third));
    expect((await admin.client.request('DELETE', `/api/users/${ids[THIRD]}`)).status).toBeLessThan(300);
    expect(await titles(member)).toEqual(['Du voisin']);
    expect(await titles(admin)).toEqual(['Du voisin', 'À moi'].sort());
    expect((await admin.client.request('GET', `/api/books/${entryOf(theirs, admin) ?? entryOf(mine, admin)}/share`)).status).toBe(200);
    expect((await admin.client.request('GET', `/api/books/${mine}`)).body).toMatchObject({ shared: false, shared_with: 0 });
  });

  it('fusion de doublons : ceux qui voyaient l’un voient l’autre, et personne d’autre', async () => {
    const [keep, other] = [await add('Double'), ((await admin.client.upload(await buildEpub({ title: 'Double', chapterText: 'autre', series: { name: 'Prêts', index: 1 } }), 'd.epub')).body as { id: number }).id];
    await share(other, only(member));
    expect((await admin.client.request('POST', '/api/duplicates/merge', { json: { keep, remove: [other] } })).status).toBe(200);
    expect((await admin.client.request('GET', `/api/books/${keep}/share`)).body).toEqual({ shared: true, users: [ids[MEMBER_USER]] });
    expect([await titles(member), await titles(third)]).toEqual([['Double'], []]);
  });

  it('bibliothèque commune : rien à partager, aucun compte proposé ; les choix reviennent en mode séparé', async () => {
    const id = await add('Prêt');
    await share(id, only(member));
    context.books.setLibraryMode('shared');
    expect((await share(id, only(third))).status).toBe(409);
    expect(await titles(third)).toEqual(['Prêt']);
    context.books.setLibraryMode('private');
    expect([await titles(member), await titles(third)]).toEqual([['Prêt'], []]);
    await context.close();
    await start('shared');
    expect((await member.client.request('GET', '/api/share-accounts')).body).toEqual([]);
  });
});
