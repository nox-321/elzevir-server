import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

let context: TestContext;
afterEach(() => context.close());

async function connect(username: string, password: string): Promise<ApiClient> {
  const client = new ApiClient(context.baseUrl);
  await client.login(username, password);
  return client;
}
const me = async (client: ApiClient) => (await client.request('GET', '/api/auth/me')).body as { show_guide: boolean; app_installed: boolean };
const list = async (client: ApiClient, query = '') => (await client.request('GET', `/api/books${query}`)).body as { total: number; has_books: boolean; has_device: boolean };

describe('Guide « Pour commencer »', () => {
  it('au premier administrateur d’un serveur neuf seulement, jusqu’à ce qu’il le masque', async () => {
    context = await createTestContext();
    const admin = await connect(ADMIN_USER, ADMIN_PASSWORD);
    const member = await connect(MEMBER_USER, MEMBER_PASSWORD);
    expect(await me(admin)).toMatchObject({ show_guide: true, app_installed: false });
    expect(await me(member)).toMatchObject({ show_guide: false });
    const second = context.users.create({ username: 'second', passwordHash: 'x', syncKeyMd5: 'x', role: 'admin' });
    expect(second.show_guide).toBe(0);

    expect((await admin.request('PATCH', '/api/auth/me', { json: { show_guide: false } })).body).toEqual({ show_guide: false });
    expect(await me(await connect(ADMIN_USER, ADMIN_PASSWORD))).toMatchObject({ show_guide: false, app_installed: false });
    await admin.request('PATCH', '/api/auth/me', { json: { show_guide: true, app_installed: true } });
    expect(await me(admin)).toMatchObject({ show_guide: true, app_installed: true });
    expect(await me(member)).toMatchObject({ show_guide: false, app_installed: false });
    expect((await admin.request('PATCH', '/api/auth/me', { json: { show_guide: 1 } })).status).toBe(400);
  });

  it('dit si le compte a un livre, même hors du filtre ou à la corbeille, et rien des livres des autres', async () => {
    context = await createTestContext();
    const admin = await connect(ADMIN_USER, ADMIN_PASSWORD);
    const member = await connect(MEMBER_USER, MEMBER_PASSWORD);
    expect(await list(admin)).toMatchObject({ total: 0, has_books: false, has_device: false });
    const { id } = (await admin.upload(await buildEpub({ title: 'Premier' }))).body as { id: number };
    expect(await list(admin, '?q=introuvable')).toMatchObject({ total: 0, has_books: true });
    expect(await list(member)).toMatchObject({ has_books: false });
    await admin.request('DELETE', `/api/books/${id}`);
    expect(await list(admin)).toMatchObject({ total: 0, has_books: true });
  });
});
