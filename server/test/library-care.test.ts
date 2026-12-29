import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NewBook } from '../src/repos/books.js';
import { findGaps } from '../src/repos/series-gaps.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';

let context: TestContext;
let admin: ApiClient;
let member: ApiClient;
let count = 0;

beforeEach(async () => {
  context = await createTestContext({ TRUST_PROXY: '1' });
  admin = new ApiClient(context.baseUrl);
  member = new ApiClient(context.baseUrl);
  await admin.login(ADMIN_USER, ADMIN_PASSWORD);
  await member.login(MEMBER_USER, MEMBER_PASSWORD);
});
afterEach(() => context.close());

const md5 = (n: number) => n.toString(16).padStart(32, '0');
const KOBO = 'a'.repeat(32);
const KINDLE = 'B'.repeat(32);

function add(fields: Partial<NewBook> = {}, owner = context.adminId) {
  count += 1;
  const partial = md5(count + 100_000);
  const { id } = context.books.createWithHash(owner, {
    title: `Livre ${count}`, sort_title: `Livre ${count}`, authors: [], series: null, series_index: null, language: null, isbn: null, publisher: null,
    published_date: null, description: null, file_path: `${count}.epub`, file_hash_md5: md5(count), partial_md5: partial, file_size: 1, ...fields,
  });
  return { id, md5: partial };
}

async function device(method: string, url: string, json: unknown, authorization = `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64')}`) {
  const response = await fetch(`${context.baseUrl}${url}`, {
    method,
    headers: { authorization, 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
    body: JSON.stringify(json),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
const get = async <T>(url: string, client = admin) => (await client.request('GET', url)).body as T;

describe('Tomes manquants', () => {
  it('compte les entiers absents, sans confondre 4.5 et 4', () => {
    expect(findGaps([1, 2, 4.5, 8])).toEqual([[3, 7]]);
    expect(findGaps([2, 5, 5, 0])).toEqual([[1, 1], [3, 4]]);
    expect(findGaps([1, 2, 3])).toEqual([]);
    expect(findGaps([])).toEqual([]);
    expect(findGaps([1, 3, 6], 4)).toEqual([[4, 5]]);
    expect(findGaps([99_999])).toEqual([[1, 99_998]]);
  });

  it('s’affiche avec les séries, s’ignore, et revient si un tome manque plus loin', async () => {
    for (const index of [1, 4]) add({ series: 'Cycle', series_index: index });
    add({ series: 'Sans numéro' });
    const cycle = async (client = admin) => (await get<Array<{ series: string }>>('/api/series', client)).find(({ series }) => series === 'Cycle');
    expect(await get('/api/series')).toEqual([
      { series: 'Cycle', count: 2, missing: [[2, 3]], ignored: false },
      { series: 'Sans numéro', count: 1, missing: [], ignored: false },
    ]);
    const ignore = (ignored: boolean) => admin.request('PUT', '/api/series/gaps', { json: { series: 'Cycle', ignored } });
    expect((await ignore(true)).status).toBe(204);
    expect(await cycle()).toMatchObject({ missing: [], ignored: true });
    add({ series: 'Cycle', series_index: 6 });
    expect(await cycle()).toMatchObject({ missing: [[5, 5]], ignored: false });
    await ignore(false);
    expect(await cycle()).toMatchObject({ missing: [[2, 3], [5, 5]] });
    expect(await cycle(member)).toBeUndefined();
    expect((await admin.request('PUT', '/api/series/gaps', { json: { series: 'Inconnue', ignored: true } })).status).toBe(204);
  });
});

describe('Objectif et bilan', () => {
  it('objectif par année et par compte, auteurs et mois', async () => {
    const year = new Date().getFullYear();
    const verne = [{ name: 'Jules Verne', file_as: 'Verne, Jules' }];
    const [a, b] = [add({ authors: verne }), add({ authors: [...verne, { name: 'Ève Petit', file_as: 'Petit, Ève' }] })];
    for (const { id } of [a, b]) await admin.request('PATCH', `/api/books/${id}/status`, { json: { status: 'read' } });
    context.db.prepare('UPDATE library_entries SET finished_at = ? WHERE id = ?').run(Date.UTC(2024, 4, 10, 12) / 1000, a.id);
    await device('PUT', '/device/statistics', { format: 1, device_id: KOBO, books: [{ book: b.md5, state: md5(1), days: [['2024-05-02', 600, 5]] }] });

    const goal = (json: object, client = admin) => client.request('PUT', '/api/statistics/goal', { json });
    expect((await goal({ year, books: 20 })).status).toBe(204);
    expect(await get(`/api/statistics?year=${year}`)).toMatchObject({ goal: 20, finished: [{ id: b.id }], authors: [{ name: 'Ève Petit', finished: 1 }, { name: 'Jules Verne', finished: 1 }] });
    const old = await get<{ months: object[]; authors: object[] }>('/api/statistics?year=2024');
    expect(old).toMatchObject({ goal: null, authors: [{ name: 'Jules Verne', finished: 1, seconds: 600 }, { name: 'Ève Petit', finished: 0, seconds: 600 }] });
    expect(old.months).toHaveLength(12);
    expect(old.months[4]).toEqual({ month: 5, finished: 1, seconds: 600, pages: 5 });
    expect(await get('/api/statistics', member)).toMatchObject({ goal: null, years: [year], year, finished: [] });
    expect((await goal({ year, books: 0 })).status).toBe(400);
    await goal({ year, books: null });
    expect(await get(`/api/statistics?year=${year}`)).toMatchObject({ goal: null });
  });
});

describe('Liseuses : renommer, oublier', () => {
  const identity = (id: string, name: string) => ({ format: 1, device: 'Kobo', device_id: id, name, model: 'Kobo' });
  const inventory = (id: string, name: string, books: string[] = []) => device('PUT', '/device/inventory', { ...identity(id, name), books });
  const names = async () => (await get<Array<{ name: string }>>('/api/inventories')).map(({ name }) => name);

  async function pair(id: string, name: string) {
    const { code, poll_token: poll } = (await device('POST', '/device/pair', { device_id: id, name, model: 'Kobo' })).body as Record<string, string>;
    await admin.request('POST', '/api/device-pairings/confirm', { json: { code } });
    return () => device('POST', '/device/pair/poll', { poll_token: poll });
  }

  it('le nom choisi l’emporte sur celui de la liseuse, dans tout le compte', async () => {
    await inventory(KOBO, 'Envoyé');
    expect((await admin.request('PATCH', `/api/devices/${KOBO.toUpperCase()}`, { json: { name: ' Salon ' } })).status).toBe(204);
    await inventory(KOBO, 'Envoyé encore');
    await device('POST', '/device/backups', { ...identity(KOBO, 'Et encore'), koreader_version: '1', files: { 'settings.reader.lua': { a: 1 } } });
    expect(await names()).toEqual(['Salon']);
    expect(await get('/api/backups')).toMatchObject([{ name: 'Salon' }]);
    await (await pair(KOBO, 'Envoyé'))();
    expect(await get('/api/device-tokens')).toMatchObject([{ name: 'Salon', device_id: KOBO }]);
    for (const name of ['', 'x'.repeat(41)]) expect((await admin.request('PATCH', `/api/devices/${KOBO}`, { json: { name } })).status).toBe(400);
    expect((await member.request('PATCH', `/api/devices/${KOBO}`, { json: { name: 'Prise' } })).status).toBe(404);
    expect((await member.request('DELETE', `/api/devices/${KOBO}`)).status).toBe(404);
  });

  it('oublier révoque l’accès et retire envois et inventaire ; sauvegardes et statistiques restent', async () => {
    const book = add();
    const other = add();
    await inventory(KOBO, 'Kobo', [other.md5]);
    await inventory(KINDLE, 'Kindle', [other.md5]);
    await device('POST', '/device/backups', { ...identity(KOBO, 'Kobo'), koreader_version: '1', files: { 'settings.reader.lua': { a: 1 } } });
    await device('PUT', '/device/statistics', { format: 1, device_id: KOBO, books: [{ book: other.md5, state: md5(1), days: [['2025-05-02', 600, 5]] }] });
    const { token, username } = (await (await pair(KOBO, 'Kobo'))()).body as { token: string; username: string };
    const access = `Basic ${Buffer.from(`${username}:${token}`).toString('base64')}`;
    expect((await device('PUT', '/device/inventory', { ...identity(KOBO, 'Kobo'), books: [] }, access)).status).toBe(200);
    await admin.request('PATCH', `/api/books/${book.id}/sync`, { json: { enabled: true } });
    // Une nouvelle association, confirmée mais pas encore retirée par la liseuse.
    const late = await pair(KOBO, 'Kobo');

    expect((await admin.request('DELETE', `/api/devices/${KOBO}`)).status).toBe(204);
    expect((await device('PUT', '/device/inventory', { ...identity(KOBO, 'Kobo'), books: [] }, access)).status).toBe(401);
    expect((await late()).body).not.toHaveProperty('token');
    expect(await get('/api/device-tokens')).toEqual([]);
    expect(await names()).toEqual(['Kindle']);
    expect(await get(`/api/books/${book.id}`)).toMatchObject({ sync_enabled: false, send_targets: [] });
    expect(await get('/api/backups')).toHaveLength(1);
    expect(await get('/api/statistics?year=2025')).toMatchObject({ total_seconds: 600 });
    // Sans sauvegarde, il n'en reste rien, pas même le nom choisi.
    await admin.request('PATCH', `/api/devices/${KINDLE.toLowerCase()}`, { json: { name: 'Chambre' } });
    await admin.request('DELETE', `/api/devices/${KINDLE}`);
    await inventory(KINDLE, 'Kindle');
    expect(await names()).toEqual(['Kindle']);
  });
});

describe('Notes et avis', () => {
  const save = (id: number, json: object, client = admin) => client.request('PUT', `/api/books/${id}/review`, { json });
  const send = (books: object[], deviceId: string | null = KOBO) => device('PUT', '/device/reviews', { ...(deviceId ? { device_id: deviceId } : {}), books });
  const read = async (id: number, client = admin) => {
    const { rating, review } = await get<{ rating: number | null; review: string | null }>(`/api/books/${id}`, client);
    return [rating, review];
  };

  it('privés, triés et filtrés, sans toucher à la date du livre', async () => {
    const [a, b, c] = [add(), add(), add()];
    context.books.setShare(context.adminId, a.id, 'all');
    const before = await get<{ updated_at: string }>(`/api/books/${a.id}`);
    expect((await save(a.id, { rating: 3, review: ' Bien. ' })).body).toEqual({ rating: 3, review: 'Bien.' });
    await save(b.id, { rating: 5 });
    expect(await get(`/api/books/${a.id}`)).toMatchObject({ updated_at: before.updated_at });
    const [seen] = (await get<{ items: Array<{ id: number }> }>('/api/books', member)).items;
    expect(await read(seen!.id, member)).toEqual([null, null]);
    expect((await save(seen!.id, { rating: 1 }, member)).status).toBe(200);
    expect(await read(a.id)).toEqual([3, 'Bien.']);

    const ids = async (query: string) => (await get<{ items: Array<{ id: number }> }>(`/api/books?${query}`)).items.map(({ id }) => id);
    expect(await ids('sort=rating')).toEqual([b.id, a.id, c.id]);
    expect(await ids('rating=5')).toEqual([b.id]);
    expect(await ids('rating=none')).toEqual([c.id]);
    expect((await admin.request('GET', '/api/books?rating=6')).status).toBe(400);
    for (const bad of [{}, { rating: 0 }, { rating: 6 }, { rating: 2.5 }, { review: 'x'.repeat(20_001) }]) expect((await save(a.id, bad)).status).toBe(400);
    await save(a.id, { rating: null });
    expect(await read(a.id)).toEqual([null, 'Bien.']);
    expect((await save(b.id, { rating: 1 }, member)).status).toBe(404);
  });

  it('de la liseuse : une valeur vide n’efface pas celle du site, sinon la dernière l’emporte', async () => {
    const book = add();
    const item = (rating: number | null, review: string | null = null) => [{ partial_md5: book.md5.toUpperCase(), rating, review }];
    expect(await send([...item(4, 'De la liseuse'), { partial_md5: md5(999), rating: 1, review: null }])).toEqual({
      status: 200,
      body: { received: 1, ignored: [md5(999)] },
    });
    expect(await read(book.id)).toEqual([4, 'De la liseuse']);
    await save(book.id, { rating: 2, review: 'Du site' });
    // Le même envoi, répété à chaque synchronisation, ne change rien ; une valeur vide non plus.
    await send(item(4, 'De la liseuse'));
    await send(item(null, ''));
    expect(await read(book.id)).toEqual([2, 'Du site']);
    await send(item(5));
    expect(await read(book.id)).toEqual([5, 'Du site']);
    // Une autre liseuse ne retire pas ce qu'elle n'a pas envoyé ; celle-ci, si.
    await send(item(null), KINDLE);
    expect(await read(book.id)).toEqual([5, 'Du site']);
    await send(item(null));
    expect(await read(book.id)).toEqual([null, 'Du site']);
  });

  it('au premier envoi d’une liseuse, ce qui a été saisi sur le site reste', async () => {
    const [a, b] = [add(), add()];
    await save(a.id, { rating: 2, review: 'Du site' });
    await send([{ partial_md5: a.md5, rating: 5, review: 'Ancien' }, { partial_md5: b.md5, rating: 3 }]);
    expect(await read(a.id)).toEqual([2, 'Du site']);
    expect(await read(b.id)).toEqual([3, null]);
    await send([{ partial_md5: a.md5, rating: 4, review: 'Ancien' }]);
    expect(await read(a.id)).toEqual([4, 'Du site']);
  });

  it('refuse un envoi invalide en entier, et accepte une liseuse sans identifiant', async () => {
    const book = add();
    for (const bad of [{ rating: 6 }, { rating: '4' }, { rating: 2, autre: 1 }]) {
      expect((await send([{ partial_md5: book.md5, ...bad }])).status).toBe(400);
    }
    expect((await send([{ partial_md5: 'x', rating: 1 }])).status).toBe(400);
    expect(await read(book.id)).toEqual([null, null]);
    expect((await send([{ partial_md5: book.md5, rating: 4 }], null)).status).toBe(200);
    expect(await read(book.id)).toEqual([4, null]);
    const plain = await fetch(`${context.baseUrl}/device/reviews`, { method: 'PUT' });
    expect(plain.status).toBeGreaterThanOrEqual(400);
  });
});
