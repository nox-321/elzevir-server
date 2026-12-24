import { readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

describe('Import depuis la liseuse', () => {
  let context: TestContext;
  let admin: ApiClient;
  let epub: Buffer;

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    epub = await buildEpub({ title: 'Par USB', chapterText: 'usb' });
  });

  afterEach(async () => {
    await context.close();
  });

  async function send(user = ADMIN_USER, password = ADMIN_PASSWORD, extra: Record<string, string> = {}) {
    const form = new FormData();
    form.append('file', new Blob([epub], { type: 'application/epub+zip' }), 'usb.epub');
    const response = await fetch(`${context.baseUrl}/device/books`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`, 'x-forwarded-proto': 'https', ...extra },
      body: form,
    });
    return { status: response.status, body: (await response.json()) as { status?: string } };
  }

  const items = async () => ((await admin.request('GET', '/api/books')).body as { items: Array<{ id: number }> }).items;

  it('ajoute un livre une seule fois, sans le marquer pour la liseuse', async () => {
    expect(await send()).toMatchObject({ status: 201, body: { status: 'added' } });
    expect(await send()).toMatchObject({ status: 200, body: { status: 'present' } });
    expect(await items()).toHaveLength(1);
    expect((await items())[0]).toMatchObject({ sync_enabled: false });
  });

  it('ne fait pas revenir un livre supprimé, sauf nouvel ajout par le web', async () => {
    await send();
    const id = (await items())[0]!.id;
    await admin.request('DELETE', `/api/books/${id}`);
    await admin.request('DELETE', `/api/trash/${id}`);
    expect(await send()).toMatchObject({ status: 409, body: { status: 'removed' } });
    expect((await admin.upload(epub, 'usb.epub')).status).toBe(201);
    expect((await send()).status).toBe(200);
  });

  it('ne stocke qu’un fichier pour deux comptes', async () => {
    await send();
    expect((await send(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(201);
    expect(readdirSync(context.config.booksDir)).toHaveLength(1);
  });

  it('refuse un mauvais mot de passe et une requête venant d’un autre site', async () => {
    expect((await send(ADMIN_USER, 'faux mot de passe')).status).toBe(401);
    expect((await send(ADMIN_USER, ADMIN_PASSWORD, { origin: 'https://ailleurs.example' })).status).toBe(403);
    expect(await items()).toHaveLength(0);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  async function forced() {
    const form = new FormData();
    form.append('force', '1');
    form.append('file', new Blob([epub], { type: 'application/epub+zip' }), 'usb.epub');
    const response = await fetch(`${context.baseUrl}/device/books`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64')}`, 'x-forwarded-proto': 'https' },
      body: form,
    });
    return { status: response.status, body: (await response.json()) as { status?: string } };
  }

  it('remet un livre supprimé seulement sur demande, avec son état s’il est à la corbeille', async () => {
    await send();
    const id = (await items())[0]!.id;
    await admin.request('PATCH', `/api/books/${id}/status`, { json: { status: 'read' } });
    await admin.request('DELETE', `/api/books/${id}`);
    expect((await send()).status).toBe(409);
    expect(await forced()).toMatchObject({ status: 200, body: { status: 'restored' } });
    expect((await items())[0]).toMatchObject({ id, status: 'read' });

    await admin.request('DELETE', `/api/books/${id}`);
    await admin.request('DELETE', `/api/trash/${id}`);
    expect((await forced()).status).toBe(201);
    expect(await items()).toHaveLength(1);
  });
});
