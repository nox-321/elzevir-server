import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface BookJson {
  id: number;
  title: string;
  file_hash_md5: string;
  authors: Array<{ name: string; file_as: string }>;
  series: string | null;
  status: string;
  status_source: string;
  has_cover: boolean;
  deleted_at: string | null;
  hashes?: Array<{ hash_md5: string; is_current: number }>;
}
interface ListJson {
  items: BookJson[];
  total: number;
  page: number;
  perPage: number;
}

describe('API REST', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;

  beforeAll(async () => {
    context = await createTestContext();
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    expect((await admin.login(ADMIN_USER, ADMIN_PASSWORD)).status).toBe(200);
    expect((await member.login(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(200);
  });
  afterAll(async () => {
    await context.close();
  });

  it('expose la sonde de santé sans authentification', async () => {
    const response = await new ApiClient(context.baseUrl).request('GET', '/api/health');
    expect(response).toMatchObject({ status: 200, body: { state: 'OK' } });
  });

  it('exige une session sur les routes /api (sauf login et health)', async () => {
    const anonymous = new ApiClient(context.baseUrl);
    for (const [method, url] of [
      ['GET', '/api/books'],
      ['GET', '/api/auth/me'],
      ['POST', '/api/books'],
      ['GET', '/api/users'],
      ['GET', '/api/inconnue'],
    ] as const) {
      expect((await anonymous.request(method, url)).status, `${method} ${url}`).toBe(401);
    }
  });

  it('réserve /api/users aux administrateurs', async () => {
    expect((await member.request('GET', '/api/users')).status).toBe(403);
    expect((await admin.request('GET', '/api/users')).status).toBe(200);
  });

  it('pose un cookie de session httpOnly, sameSite=lax, et Secure derrière HTTPS', async () => {
    const plain = await new ApiClient(context.baseUrl).login(ADMIN_USER, ADMIN_PASSWORD);
    const cookie = plain.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^elzevir_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/Secure/i);

    const response = await fetch(`${context.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
    });
    expect(response.headers.get('set-cookie')).toMatch(/Secure/i);
  });

  it('refuse un mauvais mot de passe et un cookie falsifié', async () => {
    const wrong = await new ApiClient(context.baseUrl).login(ADMIN_USER, 'pas-le-bon-mot-de-passe');
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({ error: 'Identifiant ou mot de passe incorrect.' });

    const forged = new ApiClient(context.baseUrl);
    forged.cookie = `elzevir_session=${'a'.repeat(64)}.signature-bidon`;
    expect((await forged.request('GET', '/api/auth/me')).status).toBe(401);
  });

  it('/me masque la clé de sync, /sync-key la régénère après vérification du mot de passe', async () => {
    const me = await admin.request('GET', '/api/auth/me');
    const body = me.body as { username: string; sync_key_md5: string };
    expect(body.username).toBe(ADMIN_USER);
    expect(body.sync_key_md5).toMatch(/^[0-9a-f]{8}…$/);

    expect((await admin.request('POST', '/api/auth/sync-key', { json: { password: 'mauvais mot de passe' } })).status).toBe(403);
    const generated = await admin.request('POST', '/api/auth/sync-key', { json: { password: ADMIN_PASSWORD } });
    expect(generated.status).toBe(200);
    const { sync_key: syncKey } = generated.body as { sync_key: string };
    expect(syncKey).toMatch(/^[0-9a-f]{32}$/);
    const stored = context.users.findByUsername(ADMIN_USER)?.sync_key_md5;
    expect(stored).toBeDefined();
    expect(stored).not.toBe(syncKey);
    expect(((await admin.request('GET', '/api/auth/me')).body as { sync_key_md5: string }).sync_key_md5).toBe(`${stored?.slice(0, 8)}…`);
  });

  it('déconnecte en supprimant la session', async () => {
    const temporary = new ApiClient(context.baseUrl);
    await temporary.login(ADMIN_USER, ADMIN_PASSWORD);
    expect((await temporary.request('POST', '/api/auth/logout')).status).toBe(204);
    expect((await temporary.request('GET', '/api/auth/me')).status).toBe(401);
  });

  it('upload → liste → fiche → couverture → édition → statut → corbeille → restauration', async () => {
    const upload = await admin.upload(await buildEpub({ chapterText: 'api-1' }), 'dune.epub');
    expect(upload.status).toBe(201);
    const created = upload.body as BookJson;
    expect(created).toMatchObject({ title: 'Les enfants de dune', series: 'Dune', status: 'to_read', status_source: 'kosync', has_cover: true });
    expect(created).not.toHaveProperty('owner_id');
    expect(created).not.toHaveProperty('file_path');

    const list = (await admin.request('GET', '/api/books')).body as ListJson;
    expect(list.items.map((book) => book.id)).toContain(created.id);

    const detail = (await admin.request('GET', `/api/books/${created.id}`)).body as BookJson;
    expect(detail.hashes).toEqual([{ hash_md5: created.file_hash_md5, is_current: 1 }]);

    const cover = await fetch(`${context.baseUrl}/api/books/${created.id}/cover`, { headers: { cookie: admin.cookie } });
    expect(cover.status).toBe(200);
    expect(cover.headers.get('content-type')).toBe('image/png');

    const patched = await admin.request('PATCH', `/api/books/${created.id}`, {
      json: { title: 'Titre modifié', authors: [{ name: 'Frank Herbert' }, { name: 'Brian Herbert', file_as: 'Herbert, Brian' }], isbn: '978-0-306-40615-7', language: 'fr_fr' },
    });
    expect(patched.status).toBe(200);
    const edited = patched.body as BookJson;
    expect(edited.title).toBe('Titre modifié');
    expect(edited.file_hash_md5).not.toBe(created.file_hash_md5);
    expect(edited.authors).toEqual([
      { name: 'Frank Herbert', file_as: 'Herbert, Frank' },
      { name: 'Brian Herbert', file_as: 'Herbert, Brian' },
    ]);

    const afterPatch = (await admin.request('GET', `/api/books/${created.id}`)).body as BookJson;
    expect(afterPatch.hashes).toEqual([
      { hash_md5: edited.file_hash_md5, is_current: 1 },
      { hash_md5: created.file_hash_md5, is_current: 0 },
    ]);

    const status = await admin.request('PATCH', `/api/books/${created.id}/status`, { json: { status: 'reading' } });
    expect(status.body).toMatchObject({ status: 'reading', status_source: 'manual' });
    expect((await admin.request('PATCH', `/api/books/${created.id}/status`, { json: { status: 'lu' } })).status).toBe(400);

    expect((await admin.request('DELETE', `/api/books/${created.id}`)).status).toBe(204);
    expect((await admin.request('GET', `/api/books/${created.id}`)).status).toBe(404);
    expect(((await admin.request('GET', '/api/books')).body as ListJson).items.map((book) => book.id)).not.toContain(created.id);
    const restored = await admin.request('POST', `/api/books/${created.id}/restore`);
    expect(restored.status).toBe(200);
    expect((restored.body as BookJson).deleted_at).toBeNull();
  });

  it('cloisonne les bibliothèques : un second compte ne voit ni ne modifie les livres du premier', async () => {
    const upload = await admin.upload(await buildEpub({ chapterText: 'isolation', title: 'Livre privé' }), 'prive.epub');
    const secret = upload.body as BookJson;

    expect(((await member.request('GET', '/api/books')).body as ListJson).total).toBe(0);
    for (const [method, url, json] of [
      ['GET', `/api/books/${secret.id}`, undefined],
      ['GET', `/api/books/${secret.id}/cover`, undefined],
      ['PATCH', `/api/books/${secret.id}`, { title: 'Piraté' }],
      ['PATCH', `/api/books/${secret.id}/status`, { status: 'read' }],
      ['DELETE', `/api/books/${secret.id}`, undefined],
      ['POST', `/api/books/${secret.id}/restore`, undefined],
    ] as const) {
      const response = await member.request(method, url, json === undefined ? {} : { json });
      expect(response.status, `${method} ${url}`).toBe(404);
    }
    const intact = (await admin.request('GET', `/api/books/${secret.id}`)).body as BookJson;
    expect(intact.title).toBe('Livre privé');
  });

  it("répond 409 avec l'id du livre existant pour un doublon du même compte", async () => {
    const epub = await buildEpub({ chapterText: 'doublon-api' });
    const first = await admin.upload(epub);
    const second = await admin.upload(epub);
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ existing_book_id: (first.body as BookJson).id });
  });

  it('filtre par statut, série et recherche, avec pagination', async () => {
    const mine = new ApiClient(context.baseUrl);
    await mine.login(MEMBER_USER, MEMBER_PASSWORD);
    for (let i = 1; i <= 3; i += 1) {
      const response = await mine.upload(
        await buildEpub({ title: `Roman numéro ${i}`, creators: ['Camille Écrivaine'], series: { name: 'Saga X', index: i }, chapterText: `filtre-${i}` }),
        `r${i}.epub`,
      );
      expect(response.status).toBe(201);
    }
    const all = (await mine.request('GET', '/api/books?perPage=2&page=2')).body as ListJson;
    expect(all).toMatchObject({ total: 3, page: 2, perPage: 2 });
    expect(all.items).toHaveLength(1);
    expect(((await mine.request('GET', '/api/books?series=Saga%20X')).body as ListJson).total).toBe(3);
    expect(((await mine.request('GET', '/api/books?q=Écrivaine')).body as ListJson).total).toBe(3);
    expect(((await mine.request('GET', '/api/books?q=numéro%202')).body as ListJson).total).toBe(1);
    expect(((await mine.request('GET', '/api/books?q=%25')).body as ListJson).total).toBe(0);
    expect(((await mine.request('GET', '/api/books?status=read')).body as ListJson).total).toBe(0);
    expect((await mine.request('GET', '/api/books?status=nimporte')).status).toBe(400);
    expect((await mine.request('GET', '/api/books?page=0')).status).toBe(400);
  });

  it('valide les corps de PATCH (messages en français)', async () => {
    const created = (await admin.upload(await buildEpub({ chapterText: 'validation' }))).body as BookJson;
    for (const json of [{}, { titre: 'x' }, { isbn: '123' }, { language: 'français' }, { published_date: 'hier' }, { title: '' }]) {
      const response = await admin.request('PATCH', `/api/books/${created.id}`, { json });
      expect(response.status, JSON.stringify(json)).toBe(400);
      expect((response.body as { error: string }).error).toMatch(/^Requête invalide/);
    }
  });

  it('rejette les fichiers non EPUB et les EPUB invalides sans rien laisser', async () => {
    const wrongExtension = await admin.upload(await buildEpub({ chapterText: 'ext' }), 'livre.pdf');
    expect(wrongExtension.status).toBe(415);
    const notAZip = await admin.upload(Buffer.from('texte quelconque'), 'faux.epub');
    expect(notAZip.status).toBe(422);
    expect((notAZip.body as { error: string }).error).toMatch(/^EPUB invalide/);
    const noFile = await admin.request('POST', '/api/books', { form: new FormData() });
    expect(noFile.status).toBe(400);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('bloque une adresse après 10 connexions échouées (429)', async () => {
    const isolated = await createTestContext();
    try {
      const attacker = new ApiClient(isolated.baseUrl);
      for (let i = 0; i < 10; i += 1) expect((await attacker.login('inconnu', `mauvais-${i}-mot-de-passe`)).status).toBe(401);
      const blocked = await attacker.login(ADMIN_USER, ADMIN_PASSWORD);
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    } finally {
      await isolated.close();
    }
  });
});
