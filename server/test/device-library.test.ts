import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AttemptLimiter } from '../src/auth/bruteforce.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { FakeDevice, partialOf } from './helpers/device.js';
import { buildEpub, PNG_1X1, type FixtureOptions } from './helpers/epub-fixture.js';

interface Page {
  total: number;
  books: Array<{ id: number; title: string; cover: string | null; requested: boolean; on_device: boolean; added_at: number }>;
}

describe('Bibliothèque complète sur la liseuse', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let one: FakeDevice;

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    one = await FakeDevice.pair(context, admin, ADMIN_USER, 1);
  });
  afterEach(() => context.close());

  const add = async (options: FixtureOptions, client = admin): Promise<number> =>
    ((await client.upload(await buildEpub({ chapterText: options.title ?? '', ...options }), 'l.epub')).body as { id: number }).id;
  const page = async (query = '', device = one): Promise<Page> => (await device.call<Page>('GET', `/device/library${query}`)).body;
  const titles = async (query = '', device = one): Promise<string[]> => (await page(query, device)).books.map(({ title }) => title);
  const opds = async (device: FakeDevice): Promise<number[]> =>
    [...(await (await device.raw('GET', '/opds/recent')).text()).matchAll(/\/opds\/download\/(\d+)\.epub/g)].map((match) => Number(match[1]));

  it('liste, cherche, trie et pagine tous les livres visibles, pas seulement ceux à envoyer', async () => {
    await add({ title: 'Zèbre', creators: ['Jane Exemple'], series: { name: 'Été', index: 2 } });
    await add({ title: 'Abricot', creators: ['Paul Fictif'], series: { name: 'Été', index: 1 } });
    await add({ title: 'Mangue', creators: ['Jane Exemple'] });
    await add({ title: 'Caché' }, member);
    expect(await opds(one)).toEqual([]);
    expect(await titles()).toEqual(['Mangue', 'Abricot', 'Zèbre']);
    expect(await titles('?sort=title')).toEqual(['Abricot', 'Mangue', 'Zèbre']);
    expect(await titles('?sort=series')).toEqual(['Abricot', 'Zèbre', 'Mangue']);
    expect(await titles('?series=%C3%89t%C3%A9&sort=added')).toEqual(['Abricot', 'Zèbre']);
    expect(await titles('?q=ete+JANE&shelf=')).toEqual(['Zèbre']);
    expect(await titles('?q=%25')).toEqual([]);
    expect(await page('?sort=title&per_page=2&page=2')).toMatchObject({ format: 1, total: 3, page: 2, per_page: 2, books: [{ title: 'Zèbre', series: 'Été', series_index: 2, authors: ['Jane Exemple'], format: 'epub', status: 'to_read', rating: null }] });
    expect(await page('?page=9')).toMatchObject({ total: 3, books: [] });
    expect((await page()).books[0]!.added_at).toBeGreaterThan(Date.now() / 1000 - 60);
    expect((await one.call('GET', '/device/library/series')).body).toEqual({ format: 1, series: [{ name: 'Été', count: 2 }] });
    for (const query of ['?page=0', '?per_page=101', '?sort=x', '?format=pdf', '?shelf=a']) expect((await one.call('GET', `/device/library${query}`)).status, query).toBe(400);
  });

  it('étagères du compte, dans leur ordre ; celle d’un autre est inconnue', async () => {
    const [first, second] = [await add({ title: 'Un' }), await add({ title: 'Deux' })];
    const shelf = ((await admin.request('POST', '/api/shelves', { json: { name: 'Vacances' } })).body as { id: number }).id;
    for (const id of [first, second]) await admin.request('POST', `/api/shelves/${shelf}/books`, { json: { book_id: id } });
    expect((await one.call('GET', '/device/library/shelves')).body).toEqual({ format: 1, shelves: [{ id: shelf, name: 'Vacances', count: 2 }] });
    expect(await titles(`?shelf=${shelf}`)).toEqual(['Un', 'Deux']);
    const theirs = await FakeDevice.pair(context, member, MEMBER_USER, 2);
    expect((await theirs.call('GET', `/device/library?shelf=${shelf}`)).status).toBe(404);
  });

  it('couverture : seulement d’un livre visible, avec ETag', async () => {
    const id = await add({ title: 'Un' });
    const { cover } = (await page()).books[0]!;
    const response = await one.raw('GET', `/device/library/${id}/cover`);
    expect([response.status, response.headers.get('content-type'), response.headers.get('etag')]).toEqual([200, 'image/png', `"${cover}"`]);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG_1X1)).toBe(true);
    expect((await one.raw('GET', `/device/library/${id}/cover`, undefined, { 'if-none-match': `"${cover}"` })).status).toBe(304);
    const theirs = await FakeDevice.pair(context, member, MEMBER_USER, 2);
    expect((await theirs.call('GET', `/device/library/${id}/cover`)).status).toBe(404);
    expect((await theirs.call('PUT', `/device/library/${id}/request`)).status).toBe(404);
    await add({ title: 'Nu', withCover: false });
    expect((await page('?q=nu')).books[0]!.cover).toBeNull();
  });

  it('« Recevoir » : pour cette liseuse seulement, jusqu’à la réception ; peut s’annuler', async () => {
    const id = await add({ title: 'Un' });
    const two = await FakeDevice.pair(context, admin, ADMIN_USER, 2);
    const flags = async (device: FakeDevice) => (({ requested, on_device }) => [requested, on_device])((await page('', device)).books[0]!);
    for (let i = 0; i < 2; i += 1) expect((await one.call('PUT', `/device/library/${id}/request`)).body).toEqual({ format: 1, requested: true });
    expect([await opds(one), await opds(two), await flags(one), await flags(two)]).toEqual([[id], [], [true, false], [false, false]]);
    await two.call('PUT', `/device/library/${id}/request`);
    expect((await one.call('DELETE', `/device/library/${id}/request`)).body).toEqual({ format: 1, requested: false });
    expect([await opds(one), await opds(two)]).toEqual([[], [id]]);
    await one.call('PUT', `/device/library/${id}/request`);
    expect((await one.call('POST', '/device/received', { format: 1, books: [partialOf(context, id)] })).status).toBe(200);
    expect([await flags(one), await flags(two)]).toEqual([[false, true], [true, false]]);
    // La liseuse le redemande : il lui est renvoyé.
    await one.call('PUT', `/device/library/${id}/request`);
    expect(await opds(one)).toEqual([id]);
  });

  it('avec le mot de passe du compte : jamais pour une liseuse associée', async () => {
    const id = await add({ title: 'Un' });
    const unknown = new FakeDevice(context, ADMIN_USER, ADMIN_PASSWORD, 9);
    await unknown.call('PUT', `/device/library/${id}/request`);
    expect([await opds(unknown), await opds(one)]).toEqual([[id], []]);
    await unknown.call('DELETE', `/device/library/${id}/request`);
    expect(await opds(unknown)).toEqual([]);
    await one.call('PUT', `/device/library/${id}/request`);
    await unknown.call('PUT', `/device/library/${id}/request`);
    await unknown.call('DELETE', `/device/library/${id}/request`);
    expect([await opds(unknown), await opds(one)]).toEqual([[], [id]]);

    // Sans liseuse associée : envoi ordinaire, visible sur le site.
    const theirs = await add({ title: 'Leur' }, member);
    const only = new FakeDevice(context, MEMBER_USER, MEMBER_PASSWORD, 8);
    await only.call('PUT', `/device/library/${theirs}/request`);
    expect((await member.request('GET', `/api/books/${theirs}`)).body).toMatchObject({ sync_enabled: true });
    await only.call('DELETE', `/device/library/${theirs}/request`);
    expect((await member.request('GET', `/api/books/${theirs}`)).body).toMatchObject({ sync_enabled: false });
  });

  it('annonce la fonction, refuse sans HTTPS et au-delà de la limite', async () => {
    expect((await one.call('GET', '/device/info')).body).toMatchObject({ features: expect.arrayContaining(['library']) as unknown });
    expect((await one.raw('GET', '/device/library', undefined, { 'x-forwarded-proto': 'http' })).status).toBe(403);
    const limited = await createTestContext({ OPDS_ALLOW_HTTP: 'true' }, { deviceLibraryLimiter: new AttemptLimiter(1) });
    try {
      const device = new FakeDevice(limited, ADMIN_USER, ADMIN_PASSWORD, 1);
      expect((await device.call('GET', '/device/library')).status).toBe(200);
      expect((await device.call('GET', '/device/library')).status).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
