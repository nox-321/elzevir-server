import { rm } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { backfillPartialHashes } from '../src/epub/partial-hash-backfill.js';
import { md5String, partialMd5File } from '../src/epub/hash.js';
import { ProgressRepo } from '../src/repos/progress.js';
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
  status: string;
  status_source: string;
  updated_at: string;
  file_hash_md5: string;
  progress: { percentage: number; device: string; updated_at: number } | null;
}

const MEMBER_KEY = md5String(MEMBER_PASSWORD);
const UNKNOWN_DOCUMENT = 'a'.repeat(32);

let context: TestContext;
let member: ApiClient;

async function kosync(
  method: string,
  url: string,
  options: { user?: string; key?: string; body?: unknown; raw?: string } = {},
): Promise<{ status: number; body: Record<string, unknown>; headers: Headers }> {
  const headers: Record<string, string> = { accept: 'application/vnd.koreader.v1+json' };
  if (options.user !== undefined) headers['x-auth-user'] = options.user;
  if (options.key !== undefined) headers['x-auth-key'] = options.key;
  const body = options.raw ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined);
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${context.baseUrl}${url}`, { method, headers, ...(body !== undefined ? { body } : {}) });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : { text },
  };
}

const asMember = { user: MEMBER_USER, key: MEMBER_KEY };

function payload(document: string, percentage: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    document,
    progress: '/body/DocFragment[2]/body/p[1]/text().0',
    percentage,
    device: 'PB InkPad 4',
    device_id: 'ABC123',
    ...extra,
  };
}

function push(document: string, percentage: number, auth = asMember) {
  return kosync('PUT', '/syncs/progress', { ...auth, body: payload(document, percentage) });
}

function pull(document: string, auth = asMember) {
  return kosync('GET', `/syncs/progress/${document}`, auth);
}

async function uploadBook(client: ApiClient, chapterText: string): Promise<{ id: number; hash: string; partial: string }> {
  const response = await client.upload(await buildEpub({ title: `Livre ${chapterText}`, chapterText }), `${chapterText}.epub`);
  const { id, file_hash_md5: hash } = response.body as BookJson;
  const row = context.db
    .prepare<[number], { partial_md5: string }>('SELECT partial_md5 FROM document_hashes WHERE book_id = ? AND is_current = 1')
    .get(id);
  return { id, hash, partial: row?.partial_md5 ?? '' };
}

async function getBook(client: ApiClient, id: number): Promise<BookJson> {
  return (await client.request('GET', `/api/books/${id}`)).body as BookJson;
}

async function setup(env: Record<string, string> = { OPDS_ALLOW_HTTP: 'true' }): Promise<void> {
  context = await createTestContext(env);
  member = new ApiClient(context.baseUrl);
  await member.login(MEMBER_USER, MEMBER_PASSWORD);
}

describe('kosync : protocole et authentification', () => {
  beforeEach(async () => {
    await setup();
    return () => context.close();
  });

  it('sert healthcheck et robots.txt sans authentification', async () => {
    expect(await kosync('GET', '/healthcheck')).toMatchObject({ status: 200, body: { state: 'OK' } });
    const robots = await kosync('GET', '/robots.txt');
    expect(robots.status).toBe(200);
    expect(robots.body['text']).toContain('Disallow: /');
  });

  it('refuse l’inscription sans créer de compte', async () => {
    const before = context.users.count();
    const response = await kosync('POST', '/users/create', { body: { username: 'intrus', password: md5String('x') } });
    expect(response.status).toBe(402);
    expect(response.body).toMatchObject({ code: 2005 });
    expect(response.body['message']).toBeTruthy();
    expect(context.users.count()).toBe(before);
  });

  it('401 sans identifiants ou avec une mauvaise clé, 200 avec la bonne', async () => {
    for (const auth of [{}, { user: MEMBER_USER }, { user: MEMBER_USER, key: md5String('faux') }, { user: 'inconnu', key: MEMBER_KEY }]) {
      const response = await kosync('GET', '/users/auth', auth);
      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ code: 2001 });
    }
    expect(await kosync('GET', '/users/auth', asMember)).toMatchObject({ status: 200, body: { authorized: 'OK' } });
  });

  it('accepte la clé générée par /api/auth/sync-key', async () => {
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    const adminAuth = { user: ADMIN_USER, key: md5String(ADMIN_PASSWORD) };
    expect((await kosync('GET', '/users/auth', adminAuth)).status).toBe(401);

    const generated = await admin.request('POST', '/api/auth/sync-key', { json: { password: ADMIN_PASSWORD } });
    const { sync_key: syncKey } = generated.body as { sync_key: string };
    expect((await kosync('GET', '/users/auth', { user: ADMIN_USER, key: md5String(syncKey) })).status).toBe(200);
  });

  it('bloque après des échecs répétés sans bloquer la connexion web', async () => {
    let last = 0;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      last = (await kosync('GET', '/users/auth', { user: MEMBER_USER, key: md5String('faux') })).status;
    }
    expect(last).toBe(429);
    const blocked = await kosync('GET', '/users/auth', asMember);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
    expect((await new ApiClient(context.baseUrl).login(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(200);
  });

  it('403 avec message sur les corps invalides, sans rien enregistrer', async () => {
    const invalid = [
      { body: payload('pas-un-document', 0.5) },
      { body: payload('x'.repeat(129), 0.5) },
      { body: payload(UNKNOWN_DOCUMENT, 1.5) },
      { body: payload(UNKNOWN_DOCUMENT, -0.1) },
      { body: payload(UNKNOWN_DOCUMENT, 0.5, { progress: '' }) },
      { body: payload(UNKNOWN_DOCUMENT, 0.5, { progress: 'x'.repeat(2_001) }) },
      { body: payload(UNKNOWN_DOCUMENT, 0.5, { device: undefined }) },
      { raw: '{ pas du json' },
      { raw: JSON.stringify(payload(UNKNOWN_DOCUMENT, 0.5, { metadata: 'x'.repeat(20_000) })) },
    ];
    for (const options of invalid) {
      const response = await kosync('PUT', '/syncs/progress', { ...asMember, ...options });
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ code: 2003 });
      expect(response.body['message']).toBeTruthy();
    }
    const missing = await kosync('PUT', '/syncs/progress', { ...asMember, body: payload('', 0.5) });
    expect(missing).toMatchObject({ status: 403, body: { code: 2004 } });
    expect((await pull(UNKNOWN_DOCUMENT)).body).toEqual({});
  });

  it('ne répond jamais le front sur une route kosync inconnue', async () => {
    expect((await kosync('GET', '/syncs/autre', asMember)).status).toBe(404);
    expect((await kosync('GET', '/users/me', asMember)).status).toBe(404);
    expect((await kosync('GET', '/syncs/progress', asMember)).status).toBe(404);
  });
});

describe('kosync : progression et états', () => {
  beforeAll(() => setup());
  afterAll(() => context.close());

  it('calcule le hash partiel à l’import', async () => {
    const book = await uploadBook(member, 'import');
    const row = context.db
      .prepare<[number], { file_path: string }>('SELECT file_path FROM books WHERE id = ?')
      .get(book.id);
    expect(book.partial).toBe(await partialMd5File(path.join(context.config.booksDir, row?.file_path ?? '')));
  });

  it('accepte et restitue un document inconnu', async () => {
    const sent = await push(UNKNOWN_DOCUMENT, 0.25);
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ document: UNKNOWN_DOCUMENT });
    expect(typeof sent.body['timestamp']).toBe('number');
    expect((await pull(UNKNOWN_DOCUMENT)).body).toEqual({
      ...payload(UNKNOWN_DOCUMENT, 0.25),
      timestamp: sent.body['timestamp'],
    });
  });

  it('accepte un identifiant de document qui n’est pas un MD5', async () => {
    const document = 'kosync_probe_0001';
    expect((await push(document, 0)).status).toBe(200);
    expect((await pull(document)).body).toMatchObject({ document, percentage: 0 });
  });

  it('rattache la progression au livre et l’affiche sur la fiche', async () => {
    const book = await uploadBook(member, 'fiche');
    expect((await getBook(member, book.id)).progress).toBeNull();
    await push(book.partial, 0.42);
    expect((await pull(book.partial)).body).toMatchObject({ document: book.partial, percentage: 0.42 });
    expect((await pull(book.hash)).body).toMatchObject({ document: book.hash, percentage: 0.42 });
    expect((await getBook(member, book.id)).progress).toMatchObject({ percentage: 0.42, device: 'PB InkPad 4' });
  });

  it('conserve la progression après une édition des métadonnées', async () => {
    const book = await uploadBook(member, 'edition');
    await push(book.partial, 0.3);
    const patched = await member.request('PATCH', `/api/books/${book.id}`, { json: { title: 'Titre corrigé' } });
    expect(patched.status).toBe(200);
    const after = context.db
      .prepare<[number], { hash_md5: string; partial_md5: string }>(
        'SELECT hash_md5, partial_md5 FROM document_hashes WHERE book_id = ? AND is_current = 1',
      )
      .get(book.id);
    expect(after?.hash_md5).not.toBe(book.hash);
    expect(after?.partial_md5).toBeTruthy();
    for (const document of [book.partial, after?.partial_md5 ?? '', after?.hash_md5 ?? '']) {
      expect((await pull(document)).body).toMatchObject({ document, percentage: 0.3 });
    }
  });

  it('ne laisse rien traverser entre deux utilisateurs', async () => {
    const book = await uploadBook(member, 'cloison');
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    context.users.updateSyncKey(context.adminId, md5String('cle-admin'));
    const adminAuth = { user: ADMIN_USER, key: md5String('cle-admin') };

    await push(book.partial, 0.995, adminAuth);
    expect((await pull(book.partial)).body).toEqual({});
    expect(await getBook(member, book.id)).toMatchObject({ status: 'to_read', progress: null });
  });

  it.each([
    [0.004, 'to_read'],
    [0.005, 'reading'],
    [0.989, 'reading'],
    [0.99, 'read'],
    [1, 'read'],
  ])('progression %f → état %s, sans toucher updated_at', async (percentage, status) => {
    const book = await uploadBook(member, `seuil-${percentage}`);
    for (const table of ['books', 'library_entries']) context.db.prepare(`UPDATE ${table} SET updated_at = '2000-01-01 00:00:00' WHERE id = ?`).run(book.id);
    await push(book.partial, percentage);
    expect(await getBook(member, book.id)).toMatchObject({
      status,
      status_source: 'kosync',
      updated_at: '2000-01-01 00:00:00',
    });
  });

  it.each([
    ['read', 0.2, 'read', 'manual'],
    ['archived', 0.2, 'archived', 'manual'],
    ['archived', 1, 'archived', 'manual'],
    ['reading', 0.001, 'reading', 'manual'],
    ['to_read', 0.2, 'reading', 'kosync'],
  ])('état manuel %s puis %f → %s (%s)', async (initial, percentage, status, source) => {
    const book = await uploadBook(member, `manuel-${initial}-${percentage}`);
    await member.request('PATCH', `/api/books/${book.id}/status`, { json: { status: initial } });
    await push(book.partial, percentage);
    expect(await getBook(member, book.id)).toMatchObject({ status, status_source: source });
  });

  it('ne change pas l’état d’un livre en corbeille', async () => {
    const book = await uploadBook(member, 'corbeille');
    await member.request('DELETE', `/api/books/${book.id}`);
    expect((await push(book.partial, 1)).status).toBe(200);
    const row = context.db.prepare<[number], { status: string }>('SELECT status FROM library_entries WHERE id = ?').get(book.id);
    expect(row?.status).toBe('to_read');
  });

  it('borne le nombre de documents par utilisateur sans bloquer les mises à jour', () => {
    const repo = new ProgressRepo(context.db, 1);
    const entry = { document: 'b'.repeat(32), progress: '1', percentage: 0.1, device: 'd', device_id: '', updated_at: 1 };
    context.db.prepare('DELETE FROM kosync_progress WHERE user_id = ?').run(context.memberId);
    repo.record(context.memberId, entry);
    repo.record(context.memberId, { ...entry, percentage: 0.2 });
    expect(() => repo.record(context.memberId, { ...entry, document: 'c'.repeat(32) })).toThrow(/maximal/);
  });

  it('rattrape les hashs partiels, de façon idempotente et en tolérant un fichier absent', async () => {
    const kept = await uploadBook(member, 'rattrapage');
    const lost = await uploadBook(member, 'fichier-absent');
    context.db.prepare('UPDATE document_hashes SET partial_md5 = NULL WHERE book_id IN (?, ?)').run(kept.id, lost.id);
    const row = context.db.prepare<[number], { file_path: string }>('SELECT file_path FROM books WHERE id = ?').get(lost.id);
    await rm(path.join(context.config.booksDir, row?.file_path ?? ''));

    const errors: string[] = [];
    const deps = { books: context.books, booksDir: context.config.booksDir, logError: (m: string) => errors.push(m) };
    expect(await backfillPartialHashes(deps)).toEqual({ updated: 1, failed: 1 });
    expect(errors).toHaveLength(1);
    const restored = context.db
      .prepare<[number], { partial_md5: string }>('SELECT partial_md5 FROM document_hashes WHERE book_id = ?')
      .get(kept.id);
    expect(restored?.partial_md5).toBe(kept.partial);
    expect(await backfillPartialHashes(deps)).toEqual({ updated: 0, failed: 1 });
  });
});

describe('kosync : HTTPS', () => {
  beforeAll(() => setup({ OPDS_ALLOW_HTTP: 'false', TRUST_PROXY: '1' }));
  afterAll(() => context.close());

  it('refuse HTTP sur /users et /syncs, accepte X-Forwarded-Proto: https', async () => {
    expect((await kosync('GET', '/users/auth', asMember)).status).toBe(403);
    expect((await push(UNKNOWN_DOCUMENT, 0.5)).status).toBe(403);
    expect((await kosync('GET', '/healthcheck')).status).toBe(200);
    const secure = await fetch(`${context.baseUrl}/users/auth`, {
      headers: { 'x-auth-user': MEMBER_USER, 'x-auth-key': MEMBER_KEY, 'x-forwarded-proto': 'https' },
    });
    expect(secure.status).toBe(200);
  });
});

describe('POST /api/auth/password', () => {
  beforeAll(() => setup());
  afterAll(() => context.close());

  it('change le mot de passe, ferme les autres sessions et garde la clé de sync', async () => {
    const other = new ApiClient(context.baseUrl);
    await other.login(MEMBER_USER, MEMBER_PASSWORD);
    const change = (current: string, next: string) =>
      member.request('POST', '/api/auth/password', { json: { current, next } });

    expect((await change('mauvais mot de passe', 'un nouveau mot de passe solide')).status).toBe(403);
    expect((await change(MEMBER_PASSWORD, 'court')).status).toBe(400);
    expect((await change(MEMBER_PASSWORD, 'un nouveau mot de passe solide')).status).toBe(204);

    expect((await member.request('GET', '/api/auth/me')).status).toBe(200);
    expect((await other.request('GET', '/api/auth/me')).status).toBe(401);
    expect((await new ApiClient(context.baseUrl).login(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(401);
    expect((await new ApiClient(context.baseUrl).login(MEMBER_USER, 'un nouveau mot de passe solide')).status).toBe(200);
    expect((await kosync('GET', '/users/auth', asMember)).status).toBe(200);
  });
});
