import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchCover } from '../src/enrich/http.js';
import { openLibraryCoverCheck } from '../src/enrich/openlibrary.js';
import { normalizeDate, toIsbn13 } from '../src/enrich/text.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

const ISBN = '9782070413119';
const KEY = 'cle-de-test-secrete';

interface Result {
  proposals: Array<{ field: string; value: unknown; source: string; confidence: number }>;
  covers: Array<{ source: string }>;
  sources: Array<{ source: string; state: string; reason: string | null; cached: boolean }>;
}

describe('enrichissement', () => {
  let context: TestContext;
  let member: ApiClient;
  let admin: ApiClient;
  let fake: http.Server;
  let bookId: number;
  let mode = 'ok';
  let calls: Array<{ url: string; key: string | undefined }> = [];

  beforeAll(async () => {
    fake = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      calls.push({ url: req.url ?? '', key: req.headers['x-goog-api-key'] as string | undefined });
      const json = (body: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (url.pathname === '/api/books') {
        if (mode === 'redirection') return res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
        return json({ [`ISBN:${ISBN}`]: { details: { title: 'Les Enfants de Dune', authors: [{ name: 'Frank Herbert' }], publishers: ['Pocket'], isbn_13: [ISBN] } } });
      }
      if (url.pathname === '/search.json') return json({ numFound: 0, docs: [] });
      if (url.pathname === '/books/v1/volumes') {
        return mode === 'quota' ? json({ error: { code: 429 } }, 429) : json({ totalItems: 0 });
      }
      return res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    context = await createTestContext({
      GOOGLE_BOOKS_API_KEY: KEY,
      OPENLIBRARY_URL: base,
      OPENLIBRARY_COVERS_URL: base,
      GOOGLE_BOOKS_URL: base,
      GOOGLE_COVERS_URL: base,
    });
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    const epub = await buildEpub({ title: 'les enfants de dune', chapterText: 'enrich-1' });
    bookId = ((await member.upload(epub)).body as { id: number }).id;
    await member.request('PATCH', `/api/books/${bookId}`, { json: { isbn: ISBN, authors: [{ name: 'Frank Herbert' }] } });
  });

  afterAll(async () => {
    await context.close();
    fake.close();
  });

  beforeEach(() => {
    mode = 'ok';
    calls = [];
  });

  const enrich = async (refresh = false, client = member) => client.request('POST', `/api/books/${bookId}/enrich`, { json: { refresh } });
  const book = async () => (await member.request('GET', `/api/books/${bookId}`)).body as { title: string; updated_at: string };

  it('propose sans rien écrire, avec la clé en en-tête seulement', async () => {
    const before = await book();
    const result = (await enrich()).body as Result;
    expect(result.proposals).toContainEqual(expect.objectContaining({ field: 'title', value: 'Les Enfants de Dune', source: 'openlibrary' }));
    expect(await book()).toEqual(before);
    expect(calls.some((call) => call.key === KEY)).toBe(true);
    expect(calls.filter((call) => call.url.includes(KEY))).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('sert le cache sans rappeler les sources', async () => {
    const result = (await enrich()).body as Result;
    expect(calls).toEqual([]);
    expect(result.sources.every((source) => source.cached)).toBe(true);
  });

  it('isole la panne d’une source et ne suit pas une redirection', async () => {
    mode = 'quota';
    const quota = (await enrich(true)).body as Result;
    expect(quota.sources).toContainEqual(expect.objectContaining({ source: 'googlebooks', state: 'unavailable', reason: 'quota' }));
    expect(quota.sources).toContainEqual(expect.objectContaining({ source: 'openlibrary', state: 'ok' }));
    mode = 'redirection';
    const redirected = (await enrich(true)).body as Result;
    expect(redirected.sources.find((source) => source.source === 'openlibrary')?.state).toBe('unavailable');
  });

  it('réserve les trois routes au propriétaire du livre', async () => {
    expect((await enrich(false, admin)).status).toBe(404);
    expect((await admin.request('GET', `/api/books/${bookId}/enrich/cover?source=openlibrary`)).status).toBe(404);
    expect((await admin.request('POST', `/api/books/${bookId}/enrich/cover`, { json: { source: 'openlibrary' } })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('refuse une adresse de couverture fournie par le client', async () => {
    const response = await member.request('POST', `/api/books/${bookId}/enrich/cover`, {
      json: { source: 'openlibrary', url: 'http://169.254.169.254/' },
    });
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe('téléchargement de couverture', () => {
  const allowed = openLibraryCoverCheck('https://covers.openlibrary.org');

  it.each([
    'http://169.254.169.254/latest',
    'https://exemple.test/x.jpg',
    'http://archive.org/download/olcovers1/x.jpg',
    'https://archive.org/download/autre/x.jpg',
    'https://covers.openlibrary.org.exemple.test/x.jpg',
  ])('refuse la redirection vers %s', async (location) => {
    const seen: string[] = [];
    const fetchFn = (async (url: string) => {
      seen.push(url);
      return new Response(null, { status: 302, headers: { location } });
    }) as unknown as typeof fetch;
    await expect(fetchCover(fetchFn, 'https://covers.openlibrary.org/b/id/1-L.jpg', allowed, AbortSignal.timeout(1000))).rejects.toThrow('refusée');
    expect(seen).toHaveLength(1);
  });

  it('refuse ce qui n’est pas une image', async () => {
    const fetchFn = (async () => new Response('<html>', { headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch;
    await expect(fetchCover(fetchFn, 'https://covers.openlibrary.org/b/id/1-L.jpg', allowed, AbortSignal.timeout(1000))).rejects.toThrow('non reconnu');
  });
});

describe('normalisation et choix des propositions', () => {
  let web: any; // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeAll(async () => {
    web = await import(pathToFileURL(fileURLToPath(new URL('../../web/src/enrich.ts', import.meta.url))).href);
  });

  it('normalise ISBN et dates', () => {
    expect(toIsbn13('207041311X')).toBe(ISBN);
    expect(toIsbn13('123')).toBeNull();
    expect(normalizeDate('8 décembre 2015')).toBe('2015-12-08');
    expect(normalizeDate('sans date')).toBeNull();
  });

  it('ne précoche que les champs vides et sûrs, et lie le tome à la série', () => {
    const proposals = [
      { field: 'publisher', value: 'Pocket', confidence: 95 },
      { field: 'title', value: 'Autre', confidence: 95 },
      { field: 'language', value: 'fr', confidence: 50 },
      { field: 'series', value: 'Dune', confidence: 60 },
      { field: 'series_index', value: 3, confidence: 80 },
    ];
    const current = { publisher: null, title: 'Titre', language: null, series: null, series_index: null };
    const choices = web.initialChoices(current, { proposals, covers: [] });
    expect([...choices]).toEqual(['publisher']);
    expect([...web.toggleChoice(choices, 'series_index', proposals)]).toEqual(['publisher', 'series_index', 'series']);
    expect(web.toEnrichPatch(choices, proposals)).toEqual({ publisher: 'Pocket' });
    expect(web.toEnrichPatch(new Set(), proposals)).toBeNull();
  });
});
