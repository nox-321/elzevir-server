import { createHash } from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  ApiClient,
  MEMBER_PASSWORD,
  MEMBER_USER,
  createTestContext,
  type TestContext,
} from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface BookJson {
  id: number;
  title: string;
  file_hash_md5: string;
  file_size: number;
  status: string;
  status_source: string;
  sync_enabled: boolean;
  has_cover: boolean;
}

interface ListJson {
  items: BookJson[];
  total: number;
  page: number;
  perPage: number;
}

interface XmlEntry {
  id: string;
  title: string;
}

interface XmlFeed {
  entry?: XmlEntry[];
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  isArray: (tagName) => tagName === 'entry',
});

function parseFeed(xml: string): XmlFeed {
  expect(XMLValidator.validate(xml)).toBe(true);
  const parsed = xmlParser.parse(xml) as { feed: XmlFeed };
  expect(parsed.feed).toBeDefined();
  return parsed.feed;
}

function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

function md5Buffer(data: Buffer): string {
  return createHash('md5').update(data).digest('hex');
}

describe('Flag Synchroniser (exposition OPDS sélective)', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;

  beforeAll(async () => {
    context = await createTestContext({ TRUST_PROXY: '1', OPDS_ALLOW_HTTP: 'false' });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    expect((await admin.login(ADMIN_USER, ADMIN_PASSWORD)).status).toBe(200);
    expect((await member.login(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(200);
  });

  afterAll(async () => {
    await context.close();
  });

  function opdsFetch(urlPath: string, user = ADMIN_USER, password = ADMIN_PASSWORD): Promise<Response> {
    return fetch(`${context.baseUrl}${urlPath}`, {
      headers: {
        'x-forwarded-proto': 'https',
        authorization: basicAuth(user, password),
      },
    });
  }

  it('1. PATCH /api/books/:id/sync bascule le flag (200 puis vérification dans la liste) et exige une session (401)', async () => {
    const epub = await buildEpub({ title: 'Livre Bascule', chapterText: 'sync-toggle-1' });
    const upload = await admin.upload(epub, 'bascule.epub');
    expect(upload.status).toBe(201);
    const created = upload.body as BookJson;
    expect(created.sync_enabled).toBe(false);
    expect(created.status_source).toBe('kosync');

    const anonymous = new ApiClient(context.baseUrl);
    const unauth = await anonymous.request('PATCH', `/api/books/${created.id}/sync`, { json: { enabled: true } });
    expect(unauth.status).toBe(401);

    const enabledRes = await admin.request('PATCH', `/api/books/${created.id}/sync`, { json: { enabled: true } });
    expect(enabledRes.status).toBe(200);
    const enabledBook = enabledRes.body as BookJson;
    expect(enabledBook.sync_enabled).toBe(true);
    expect(enabledBook.status_source).toBe('kosync');

    const listAfterEnable = (await admin.request('GET', '/api/books')).body as ListJson;
    expect(listAfterEnable.items.find((b) => b.id === created.id)?.sync_enabled).toBe(true);

    const disabledRes = await admin.request('PATCH', `/api/books/${created.id}/sync`, { json: { enabled: false } });
    expect(disabledRes.status).toBe(200);
    expect((disabledRes.body as BookJson).sync_enabled).toBe(false);

    const listAfterDisable = (await admin.request('GET', '/api/books')).body as ListJson;
    expect(listAfterDisable.items.find((b) => b.id === created.id)?.sync_enabled).toBe(false);
  });

  it("2. renvoie 404 pour le livre d'un autre utilisateur (ou en corbeille) et 400 si enabled n'est pas un booléen", async () => {
    const epub = await buildEpub({ title: 'Livre Privé Sync', chapterText: 'sync-acl-2' });
    const created = (await admin.upload(epub, 'prive-sync.epub')).body as BookJson;

    const otherUserRes = await member.request('PATCH', `/api/books/${created.id}/sync`, { json: { enabled: true } });
    expect(otherUserRes.status).toBe(404);

    for (const invalidBody of [{}, { enabled: 'true' }, { enabled: 1 }, { enabled: 0 }, { enabled: null }]) {
      const badRes = await admin.request('PATCH', `/api/books/${created.id}/sync`, { json: invalidBody });
      expect(badRes.status, JSON.stringify(invalidBody)).toBe(400);
    }

    // Livre en corbeille → 404
    expect((await admin.request('DELETE', `/api/books/${created.id}`)).status).toBe(204);
    expect((await admin.request('PATCH', `/api/books/${created.id}/sync`, { json: { enabled: true } })).status).toBe(404);
  });

  it('3. OPDS masque un livre sync_enabled = 0 partout et renvoie 404 sur download et cover', async () => {
    const epub = await buildEpub({
      title: 'Invisible OPDS',
      creators: ['Claire Masquée'],
      series: { name: 'Cycle Caché', index: 1 },
      withCover: true,
      chapterText: 'sync-hidden-3',
    });
    const book = (await member.upload(epub, 'invisible.epub')).body as BookJson;
    expect(book.sync_enabled).toBe(false);
    expect(book.has_cover).toBe(true);

    const recent = parseFeed(await (await opdsFetch('/opds/recent', MEMBER_USER, MEMBER_PASSWORD)).text());
    expect((recent.entry ?? []).map((e) => e.id)).not.toContain(`urn:elzevir:book:${book.id}`);

    const search = parseFeed(await (await opdsFetch('/opds/search?q=Invisible', MEMBER_USER, MEMBER_PASSWORD)).text());
    expect((search.entry ?? []).map((e) => e.id)).not.toContain(`urn:elzevir:book:${book.id}`);

    const series = parseFeed(await (await opdsFetch('/opds/series', MEMBER_USER, MEMBER_PASSWORD)).text());
    expect((series.entry ?? []).map((e) => e.title)).not.toContain('Cycle Caché');
    expect((await opdsFetch('/opds/series/cycle-cache', MEMBER_USER, MEMBER_PASSWORD)).status).toBe(404);

    const authors = parseFeed(await (await opdsFetch('/opds/authors', MEMBER_USER, MEMBER_PASSWORD)).text());
    expect((authors.entry ?? []).map((e) => e.title)).not.toContain('Masquée, Claire');

    const status = parseFeed(await (await opdsFetch('/opds/status/to_read', MEMBER_USER, MEMBER_PASSWORD)).text());
    expect((status.entry ?? []).map((e) => e.id)).not.toContain(`urn:elzevir:book:${book.id}`);

    expect((await opdsFetch(`/opds/download/${book.id}.epub`, MEMBER_USER, MEMBER_PASSWORD)).status).toBe(404);
    expect((await opdsFetch(`/opds/cover/${book.id}`, MEMBER_USER, MEMBER_PASSWORD)).status).toBe(404);
  });

  it('4. après PATCH enabled=true, le livre réapparaît dans /opds/recent et le téléchargement est byte-identique (md5 = file_hash_md5)', async () => {
    const epub = await buildEpub({
      title: 'Visible Après Sync',
      creators: ['Lucie Synchronisée'],
      series: { name: 'Cycle Visible', index: 1 },
      withCover: true,
      chapterText: 'sync-visible-4',
    });
    const book = (await member.upload(epub, 'visible.epub')).body as BookJson;
    expect((await opdsFetch(`/opds/download/${book.id}.epub`, MEMBER_USER, MEMBER_PASSWORD)).status).toBe(404);

    const patch = await member.request('PATCH', `/api/books/${book.id}/sync`, { json: { enabled: true } });
    expect(patch.status).toBe(200);
    expect((patch.body as BookJson).sync_enabled).toBe(true);

    const recent = parseFeed(await (await opdsFetch('/opds/recent', MEMBER_USER, MEMBER_PASSWORD)).text());
    expect((recent.entry ?? []).map((e) => e.id)).toContain(`urn:elzevir:book:${book.id}`);

    const series = parseFeed(await (await opdsFetch('/opds/series', MEMBER_USER, MEMBER_PASSWORD)).text());
    expect((series.entry ?? []).map((e) => e.title)).toContain('Cycle Visible');

    const authors = parseFeed(await (await opdsFetch('/opds/authors', MEMBER_USER, MEMBER_PASSWORD)).text());
    expect((authors.entry ?? []).map((e) => e.title)).toContain('Synchronisée, Lucie');

    const coverRes = await opdsFetch(`/opds/cover/${book.id}`, MEMBER_USER, MEMBER_PASSWORD);
    expect(coverRes.status).toBe(200);

    const dlRes = await opdsFetch(`/opds/download/${book.id}.epub`, MEMBER_USER, MEMBER_PASSWORD);
    expect(dlRes.status).toBe(200);
    const body = Buffer.from(await dlRes.arrayBuffer());
    expect(body.length).toBe(book.file_size);
    expect(md5Buffer(body)).toBe(book.file_hash_md5);
  });

  it('5. GET /api/books expose sync_enabled en booléen strict pour chaque livre', async () => {
    const list = (await member.request('GET', '/api/books')).body as ListJson;
    expect(list.items.length).toBeGreaterThanOrEqual(2);
    for (const item of list.items) {
      expect(typeof item.sync_enabled).toBe('boolean');
    }
    const syncedValues = new Set(list.items.map((item) => item.sync_enabled));
    expect(syncedValues.has(true)).toBe(true);
    expect(syncedValues.has(false)).toBe(true);
  });
});
