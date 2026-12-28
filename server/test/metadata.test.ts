import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { partialMd5File } from '../src/epub/hash.js';
import { editBook } from '../src/epub/edit.js';
import type { ProposalGroup } from '../src/repos/proposals.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';
import path from 'node:path';

const KOBO = 'a'.repeat(32);
const KINDLE = 'b'.repeat(32);
let context: TestContext;
let admin: ApiClient;
let states = 0;

beforeEach(async () => {
  context = await createTestContext({ TRUST_PROXY: '1' });
  admin = await login(ADMIN_USER, ADMIN_PASSWORD);
});
afterEach(() => context.close());

async function login(user: string, password: string) {
  const client = new ApiClient(context.baseUrl);
  await client.login(user, password);
  return client;
}

const headers = (user = ADMIN_USER, password = ADMIN_PASSWORD) => ({
  authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
  'content-type': 'application/json',
  'x-forwarded-proto': 'https',
});
const state = () => (states += 1).toString(16).padStart(32, '0');

async function put(books: unknown, device = KOBO, auth = headers()) {
  const response = await fetch(`${context.baseUrl}/device/metadata`, { method: 'PUT', headers: auth, body: JSON.stringify({ format: 1, device_id: device, books }) });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
const send = (book: { md5: string }, fields: object, device = KOBO, auth = headers()) => put([{ book: book.md5, state: state(), fields }], device, auth);

async function inventory(md5: string[], device = KOBO, name = 'Kobo du salon', auth = headers()) {
  const response = await fetch(`${context.baseUrl}/device/inventory`, {
    method: 'PUT',
    headers: auth,
    body: JSON.stringify({ format: 1, device: 'Kobo', device_id: device, name, model: 'Kobo', books: md5 }),
  });
  return (await response.json()) as { metadata: Record<string, string> };
}

async function add(options: Parameters<typeof buildEpub>[0] = {}, client = admin) {
  const { body } = await client.upload(await buildEpub(options));
  const { id } = body as { id: number };
  const account = client === admin ? context.adminId : context.memberId;
  const book = context.books.findById(account, id)!;
  return { ...book, md5: await partialMd5File(path.join(context.config.booksDir, book.file_path)) };
}

const list = async (client = admin) => (await client.request('GET', '/api/metadata-proposals')).body as ProposalGroup[];
const count = async (client = admin) => ((await client.request('GET', '/api/metadata-proposals/count')).body as { count: number }).count;
const answer = (action: 'accept' | 'ignore', ids: number[], client = admin) => client.request('POST', `/api/metadata-proposals/${action}`, { json: { ids } });
const idsOf = async (...fields: string[]) => (await list()).flatMap(({ proposals }) => proposals.filter(({ field }) => fields.includes(field)).map(({ id }) => id));

describe('Modifications faites sur la liseuse', () => {
  it('deviennent des propositions avant / après, sans rien écraser', async () => {
    const book = await add({ title: 'Âme rouge', creators: ['Jean Martin'] });
    await inventory([book.md5]);
    expect((await send(book, { title: 'L’Âme rouge', authors: ['Jean Martin', 'Ève Petit'], series: 'Cycle', series_index: 2, language: 'fra', description: '<p>Un résumé.</p>' })).body).toEqual({ received: 1, ignored: [] });
    const [group, ...others] = await list();
    expect(others).toEqual([]);
    expect(group).toMatchObject({ device: 'Kobo du salon', book: { id: book.id, title: 'Âme rouge', can_edit: true } });
    // La langue, « fra » pour « fr », n'a pas changé.
    expect(group!.proposals.map(({ field, before, after }) => [field, before, after])).toEqual([
      ['title', 'Âme rouge', 'L’Âme rouge'],
      ['authors', ['Jean Martin'], ['Jean Martin', 'Ève Petit']],
      ['series', null, 'Cycle'],
      ['series_index', null, 2],
      ['description', book.description, 'Un résumé.'],
    ]);
    expect(await count()).toBe(5);
    expect(context.books.findById(context.adminId, book.id)).toMatchObject({ title: 'Âme rouge', series: null, file_hash_md5: book.file_hash_md5 });
  });

  it('acceptées une par une, suivent le chemin d’une correction', async () => {
    const book = await add({ title: 'Titre A', creators: ['Jean Martin'] });
    await send(book, { title: 'Titre B', authors: ['Jean Martin', 'Ève Petit'], series: 'Cycle', series_index: 2 });
    expect((await answer('accept', await idsOf('series_index'))).status).toBe(409);
    expect((await answer('accept', await idsOf('title'))).status).toBe(204);
    const edited = context.books.findById(context.adminId, book.id)!;
    expect(edited).toMatchObject({ title: 'Titre B', series: null });
    expect(edited.file_hash_md5).not.toBe(book.file_hash_md5);
    expect(context.books.findByHash(context.adminId, book.file_hash_md5)?.id).toBe(book.id);
    expect((await answer('accept', await idsOf('authors', 'series', 'series_index'))).status).toBe(204);
    expect(context.books.findById(context.adminId, book.id)).toMatchObject({
      authors: [{ name: 'Jean Martin', file_as: 'Martin, Jean' }, { name: 'Ève Petit', file_as: 'Petit, Ève' }],
      series: 'Cycle',
      series_index: 2,
    });
    expect(await list()).toEqual([]);
    // La liseuse, qui a toujours l'ancien fichier, renvoie la même chose ; puis le site change encore d'avis.
    await send(book, { title: 'Titre B' });
    expect(await list()).toEqual([]);
    await editBook(context.epub, context.adminId, book.id, { title: 'Titre C' });
    await send(book, { title: 'Titre B' });
    expect(await list()).toEqual([]);
  });

  it('une valeur ignorée n’est jamais reproposée, même d’une autre liseuse ; une nouvelle valeur, si', async () => {
    const book = await add({ title: 'Titre A' });
    await send(book, { title: 'Titre B' });
    await send(book, { title: 'Titre B' }, KINDLE);
    expect(await list()).toHaveLength(2);
    expect((await answer('ignore', [(await idsOf('title'))[0]!])).status).toBe(204);
    expect(await list()).toEqual([]);
    await send(book, {});
    await send(book, { title: 'Titre B' });
    expect(await count()).toBe(0);
    await send(book, { title: 'Titre D' });
    expect(await count()).toBe(1);
    await send(book, { title: 'Titre B' });
    expect(await count()).toBe(0);
  });

  it('revenir à la valeur du serveur, ou réinitialiser, retire la proposition ; la corriger sur le site aussi', async () => {
    const book = await add({ title: 'Titre A' });
    for (const back of [{ title: 'Titre A' }, {}]) {
      await send(book, { title: 'Titre B' });
      expect(await count()).toBe(1);
      await send(book, back);
      expect(await count()).toBe(0);
    }
    await send(book, { title: 'Titre B' });
    await editBook(context.epub, context.adminId, book.id, { title: 'Titre B' });
    expect(await count()).toBe(0);
  });

  it('n’accepte que ce qui a été montré, d’un seul livre et d’une seule valeur par champ', async () => {
    const book = await add({ title: 'Titre A', chapterText: 'a' });
    const other = await add({ title: 'Titre Z', chapterText: 'z' });
    await send(book, { title: 'Titre B' });
    const shown = await idsOf('title');
    await send(book, { title: 'Titre C' });
    expect((await answer('accept', shown)).status).toBe(409);
    await send(book, { title: 'Titre D' }, KINDLE);
    expect((await answer('accept', await idsOf('title'))).status).toBe(400);
    await send(book, {}, KINDLE);
    await send(other, { title: 'Titre Y' });
    expect((await answer('accept', await idsOf('title'))).status).toBe(400);
    expect((await answer('accept', [])).status).toBe(400);
    expect(context.books.findById(context.adminId, book.id)?.title).toBe('Titre A');
  });

  it('un tome sans série n’est pas proposé', async () => {
    const book = await add({ title: 'Seul' });
    await send(book, { series_index: 4 });
    expect(await count()).toBe(0);
    await editBook(context.epub, context.adminId, book.id, { series: 'Cycle', series_index: 1 });
    expect(await count()).toBe(1);
  });

  it('chacun ne voit que ses liseuses ; seul qui peut modifier la fiche accepte', async () => {
    const member = await login(MEMBER_USER, MEMBER_PASSWORD);
    const memberAuth = headers(MEMBER_USER, MEMBER_PASSWORD);
    const book = await add({ title: 'Titre A' });
    expect((await send(book, { title: 'Titre B' }, KOBO, memberAuth)).body).toEqual({ received: 0, ignored: [book.md5] });
    expect(context.db.prepare('SELECT COUNT(*) AS n FROM metadata_proposals').get()).toEqual({ n: 0 });
    await admin.request('PATCH', `/api/books/${book.id}/share`, { json: { shared: true } });
    expect((await send(book, { title: 'Titre B' }, KOBO, memberAuth)).body).toMatchObject({ received: 1 });
    expect(await list()).toEqual([]);
    const [group] = await list(member);
    expect(group).toMatchObject({ book: { can_edit: false }, device: null });
    const ids = group!.proposals.map(({ id }) => id);
    expect((await answer('accept', ids)).status).toBe(409);
    expect((await answer('ignore', ids)).status).toBe(409);
    expect((await answer('accept', ids, member)).status).toBe(403);
    expect(context.books.findById(context.adminId, book.id)?.title).toBe('Titre A');
    expect((await answer('ignore', ids, member)).status).toBe(204);
    expect(await count(member)).toBe(0);
  });

  it('la réponse à l’inventaire dit ce qui est déjà reçu, tant que le livre existe', async () => {
    const book = await add();
    expect((await inventory([book.md5])).metadata).toEqual({});
    const sent = state();
    await put([{ book: book.md5, state: sent, fields: { title: 'Autre' } }]);
    expect((await inventory([book.md5])).metadata).toEqual({ [book.md5]: sent });
    expect((await inventory([book.md5], KINDLE, 'Kindle')).metadata).toEqual({});
    context.db.prepare('DELETE FROM books').run();
    expect((await inventory([book.md5])).metadata).toEqual({});
  });

  it('refuse ce qui n’est pas conforme, et écarte ce qui n’a pas de sens', async () => {
    const book = await add();
    for (const fields of [
      { title: 5 }, { title: 'x'.repeat(501) }, { authors: 'Moi' }, { authors: Array(31).fill('x') }, { authors: [{ name: 'x' }] },
      { series_index: '3' }, { series_index: -1 }, { series_index: 1e9 }, { description: 'x'.repeat(20_001) }, { isbn: '9780306406157' }, null,
    ]) {
      expect((await send(book, fields as object)).status).toBe(400);
    }
    expect((await put([{ book: 'zz', state: state(), fields: {} }])).status).toBe(400);
    expect((await send(book, { language: 'klingon ?', title: ' \u0000 ', authors: ['', '\u0007'] })).status).toBe(200);
    expect(await list()).toEqual([]);
    expect((await fetch(`${context.baseUrl}/device/metadata`, { method: 'PUT' })).status).toBe(403);
    expect((await put([], KOBO, { ...headers(), authorization: 'Basic eDp5' })).status).toBe(401);
    // Une valeur de balisage reste du texte.
    await send(book, { title: '<img src=x onerror=alert(1)>' });
    expect((await list())[0]!.proposals[0]!.after).toBe('<img src=x onerror=alert(1)>');
  });

  it('un livre au fichier impossible à corriger garde sa proposition', async () => {
    const book = await add();
    await send(book, { title: 'Titre B' });
    const { writeFileSync } = await import('node:fs');
    writeFileSync(path.join(context.config.booksDir, book.file_path), 'abîmé');
    expect((await answer('accept', await idsOf('title'))).status).toBe(422);
    expect(await count()).toBe(1);
  });
});
