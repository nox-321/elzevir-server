import { connect } from 'node:net';
import { readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttemptLimiter } from '../src/auth/bruteforce.js';
import { listOpdsRequests } from '../src/opds/request-log.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

const ROUTE = '/provider/v1/books';
const HTTPS = { 'x-forwarded-proto': 'https' };

describe('Route d’envoi des fournisseurs', () => {
  let context: TestContext;
  let member: ApiClient;
  let token: string;

  async function setUp(env: Record<string, string> = {}, overrides: Parameters<typeof createTestContext>[1] = {}): Promise<void> {
    context = await createTestContext({ TRUST_PROXY: '1', ...env }, overrides);
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    token = await createToken('Mon programme');
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await context.close();
  });

  async function createToken(name: string): Promise<string> {
    const { status, body } = await member.request('POST', '/api/provider-tokens', { json: { name } });
    expect(status).toBe(201);
    return (body as { token: string }).token;
  }

  function form(content: Buffer, name = 'Le Phare éteint.epub', field = 'file'): FormData {
    const data = new FormData();
    data.append(field, new Blob([content]), name);
    return data;
  }

  async function post(body: FormData | string, headers: Record<string, string> = {}) {
    const response = await fetch(`${context.baseUrl}${ROUTE}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, ...HTTPS, ...headers },
      body,
    });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    return { status: response.status, headers: response.headers, body: (await response.json()) as Record<string, unknown> };
  }

  const titles = async () =>
    ((await member.request('GET', '/api/books')).body as { items: Array<{ id: number; title: string }> }).items;

  it('201 puis 200, corbeille comprise, puis 409 après suppression définitive', async () => {
    await setUp();
    const book = await buildEpub({ title: null, chapterText: 'phare' });
    const added = await post(form(book));
    const [listed] = await titles();
    expect(listed?.title).toBe('Le Phare éteint');
    expect(added).toMatchObject({ status: 201, body: { status: 'added', id: listed?.id } });
    expect(await post(form(book))).toMatchObject({ status: 200, body: { status: 'present', id: listed?.id } });

    await member.request('DELETE', `/api/books/${listed?.id}`);
    expect(await post(form(book))).toMatchObject({ status: 200, body: { status: 'present', id: listed?.id } });
    expect(await titles()).toHaveLength(0);

    expect(context.books.purgeEntry(listed!.id, context.memberId)).toBeDefined();
    const removed = await post(form(book));
    expect(removed).toMatchObject({ status: 409, body: { status: 'removed', error: expect.any(String) } });
    expect(await titles()).toHaveLength(0);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('ne révèle pas qu’un autre compte a déjà le fichier', async () => {
    await setUp();
    const book = await buildEpub({ chapterText: 'commun' });
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    expect((await admin.upload(book)).status).toBe(201);
    const added = await post(form(book));
    expect(added.status).toBe(201);
    expect(Object.keys(added.body).sort()).toEqual(['id', 'status']);
    expect(readdirSync(context.config.booksDir)).toHaveLength(1);
  });

  it('400 : pas de fichier, plusieurs fichiers, formulaire tronqué ou d’un autre type', async () => {
    await setUp();
    const book = await buildEpub();
    const none = new FormData();
    none.append('titre', 'ignoré');
    const two = form(book);
    two.append('file', new Blob([book]), 'b.epub');
    expect((await post(none)).status).toBe(400);
    expect((await post(two)).status).toBe(400);
    expect((await post(form(book, 'a.epub', 'autre'))).status).toBe(400);
    expect((await post('{}', { 'content-type': 'application/json' })).status).toBe(400);
    const cut = '--x\r\nContent-Disposition: form-data; name="file"; filename="a.epub"\r\n\r\nPK';
    expect((await post(cut, { 'content-type': 'multipart/form-data; boundary=x' })).status).toBe(400);
    expect(await titles()).toHaveLength(0);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('ignore les autres champs texte', async () => {
    await setUp();
    const data = new FormData();
    data.append('force', '1');
    data.append('file', new Blob([await buildEpub()]), 'a.epub');
    expect((await post(data)).status).toBe(201);
  });

  it('401 : jeton absent, inconnu, puis révoqué ; un blocage ne touche pas la connexion au site', async () => {
    await setUp();
    const book = await buildEpub();
    const without = await fetch(`${context.baseUrl}${ROUTE}`, { method: 'POST', headers: HTTPS, body: form(book) });
    expect(without.status).toBe(401);
    expect(without.headers.get('www-authenticate')).toBe('Bearer');
    const [{ id }] = (await member.request('GET', '/api/provider-tokens')).body as [{ id: number }];
    expect((await member.request('DELETE', `/api/provider-tokens/${id}`)).status).toBe(204);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const refused = await post(form(book), attempt % 2 ? { authorization: 'Bearer elz_faux' } : {});
      expect(refused.status).toBe(401);
      expect(refused.headers.get('www-authenticate')).toBe('Bearer');
    }
    const blocked = await post(form(book));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await new ApiClient(context.baseUrl).login(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(200);
  });

  it('403 : HTTP non chiffré, navigateur, mot de passe temporaire', async () => {
    await setUp();
    const book = await buildEpub();
    expect((await post(form(book), { 'x-forwarded-proto': 'http' })).status).toBe(403);
    expect((await post(form(book), { origin: 'https://ailleurs.example' })).status).toBe(403);
    context.users.resetPassword(context.adminId, context.memberId, 'x');
    expect((await post(form(book))).status).toBe(403);
    expect(context.db.prepare('SELECT COUNT(*) AS n FROM books').get()).toEqual({ n: 0 });
  });

  it('OPDS_ALLOW_HTTP=true accepte HTTP', async () => {
    await setUp({ OPDS_ALLOW_HTTP: 'true' });
    expect((await post(form(await buildEpub()), { 'x-forwarded-proto': 'http' })).status).toBe(201);
  });

  it('408 sans corps : envoi interrompu par le silence', async () => {
    await setUp({}, { reception: { requestMs: 5_000, uploadMs: 5_000, idleMs: 100 } });
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(new URL(context.baseUrl).port), '127.0.0.1', () => {
        socket.write(
          `POST ${ROUTE} HTTP/1.1\r\nHost: x\r\nX-Forwarded-Proto: https\r\nAuthorization: Bearer ${token}\r\n` +
            'Content-Type: multipart/form-data; boundary=x\r\nContent-Length: 1000\r\n\r\n--x\r\n',
        );
      });
      let received = '';
      socket.on('data', (chunk) => (received += chunk.toString()));
      socket.on('close', () => resolve(received));
      socket.on('error', reject);
    });
    expect(reply).toMatch(/^HTTP\/1\.1 408 /);
    expect(reply.split('\r\n\r\n')[1]).toBe('');
  });

  it('413 : EPUB de plus de 100 Mo', async () => {
    await setUp();
    const big = Buffer.alloc(100 * 1024 * 1024 + 1);
    (await buildEpub()).copy(big);
    expect((await post(form(big))).status).toBe(413);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('415 : autre extension ; 422 : contenu invalide, archive RAR comprise', async () => {
    await setUp();
    expect((await post(form(await buildEpub(), 'livre.pdf'))).status).toBe(415);
    expect((await post(form(Buffer.from('bonjour'), 'livre.epub'))).status).toBe(422);
    expect((await post(form(Buffer.from('bonjour'), 'livre.cbz'))).status).toBe(422);
    expect((await post(form(Buffer.from('Rar!\x1a\x07\x00', 'latin1'), 'livre.cbz'))).status).toBe(422);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('429 : trop d’envois, refus compris', async () => {
    await setUp({}, { providerLimiters: { failures: new AttemptLimiter(), uploads: new AttemptLimiter(2) } });
    const book = await buildEpub();
    expect((await post(form(book, 'a.pdf'))).status).toBe(415);
    expect((await post(form(book))).status).toBe(201);
    const refused = await post(form(book));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('500 : erreur du serveur, sans détail', async () => {
    await setUp();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(context.books, 'addKnown').mockImplementation(() => {
      throw new Error('disque plein');
    });
    const failed = await post(form(await buildEpub()));
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('disque');
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('n’ouvre aucune autre route', async () => {
    await setUp();
    const basic = `Basic ${Buffer.from(`${MEMBER_USER}:${token}`).toString('base64')}`;
    for (const authorization of [`Bearer ${token}`, basic]) {
      for (const [method, url] of [
        ['GET', '/api/books'],
        ['GET', '/api/auth/me'],
        ['POST', '/api/provider-tokens'],
        ['GET', '/api/modules'],
        ['GET', '/opds/recent'],
        ['POST', '/device/books'],
        ['GET', '/device/backups'],
        ['GET', '/users/auth'],
      ] as const) {
        const { status } = await fetch(`${context.baseUrl}${url}`, { method, headers: { ...HTTPS, authorization } });
        expect(status, `${method} ${url}`).toBe(401);
      }
    }
    for (const [method, url] of [['GET', ROUTE], ['DELETE', `${ROUTE}/1`], ['GET', '/provider/v1']] as const) {
      const { status } = await fetch(`${context.baseUrl}${url}`, { method, headers: { ...HTTPS, authorization: `Bearer ${token}` } });
      expect(status, `${method} ${url}`).toBe(404);
    }
  });

  it('garde seulement l’empreinte du jeton, et ne le journalise nulle part', async () => {
    const written: string[] = [];
    const capture = (chunk: unknown) => (written.push(String(chunk)), true);
    vi.spyOn(process.stdout, 'write').mockImplementation(capture as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(capture as never);
    await setUp();
    expect(token).toMatch(/^elz_[A-Za-z0-9_-]{43}$/);
    await post(form(await buildEpub()), { 'user-agent': `client ${token}` });
    await fetch(`${context.baseUrl}${ROUTE}/${token}?token=${token}`, { headers: { ...HTTPS, authorization: `Bearer ${token}` } });
    await fetch(`${context.baseUrl}/opds/`, { headers: { ...HTTPS, authorization: `Basic ${Buffer.from(`${token}:x`).toString('base64')}` } });
    expect(written.join('')).toContain('[provider] 201');
    expect(written.join('')).not.toContain(token);
    expect(JSON.stringify(listOpdsRequests(200))).not.toContain(token);
    expect(JSON.stringify(context.db.prepare('SELECT * FROM provider_tokens').all())).not.toContain(token);
    const listed = await member.request('GET', '/api/provider-tokens');
    expect(listed.body).toMatchObject([{ name: 'Mon programme', last_used_at: expect.any(Number) }]);
    expect(JSON.stringify(listed.body)).not.toMatch(/elz_|sha/);
  });

  it('dix jetons au plus par compte ; chacun ne voit et ne révoque que les siens ; supprimés avec le compte', async () => {
    await setUp();
    for (let count = 1; count < 10; count += 1) await createToken(`n° ${count}`);
    expect((await member.request('POST', '/api/provider-tokens', { json: { name: 'de trop' } })).status).toBe(409);
    expect((await member.request('POST', '/api/provider-tokens', { json: { name: ' ' } })).status).toBe(400);
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    expect((await admin.request('GET', '/api/provider-tokens')).body).toEqual([]);
    const [{ id }] = (await member.request('GET', '/api/provider-tokens')).body as [{ id: number }];
    expect((await admin.request('DELETE', `/api/provider-tokens/${id}`)).status).toBe(404);
    context.users.deleteAccount(context.adminId, context.memberId, 'delete');
    expect(context.db.prepare('SELECT COUNT(*) AS n FROM provider_tokens').get()).toEqual({ n: 0 });
    expect((await post(form(await buildEpub()))).status).toBe(401);
  });

  it('refuse un jeton révoqué pendant l’envoi', async () => {
    await setUp();
    const reply = await new Promise<string>((resolve, reject) => {
      const book = 'contenu';
      const head = '--x\r\nContent-Disposition: form-data; name="file"; filename="a.epub"\r\n\r\n';
      const tail = '\r\n--x--\r\n';
      const socket = connect(Number(new URL(context.baseUrl).port), '127.0.0.1', () => {
        socket.write(
          `POST ${ROUTE} HTTP/1.1\r\nHost: x\r\nConnection: close\r\nX-Forwarded-Proto: https\r\nAuthorization: Bearer ${token}\r\n` +
            `Content-Type: multipart/form-data; boundary=x\r\nContent-Length: ${head.length + book.length + tail.length}\r\n\r\n${head}`,
        );
        setTimeout(() => {
          context.db.prepare('DELETE FROM provider_tokens').run();
          socket.write(book + tail);
        }, 200);
      });
      let received = '';
      socket.on('data', (chunk) => (received += chunk.toString()));
      socket.on('close', () => resolve(received));
      socket.on('error', reject);
    });
    expect(reply).toMatch(/^HTTP\/1\.1 401 /);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('annonce la version du serveur au compte connecté', async () => {
    await setUp();
    expect((await member.request('GET', '/api/auth/me')).body).toMatchObject({ server_version: '1.4.0' });
  });
});
