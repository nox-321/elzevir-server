import { readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface Book {
  id: number;
  title: string;
}

describe('Partage et droits', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;

  async function start(mode: 'private' | 'shared'): Promise<void> {
    context = await createTestContext({ LIBRARY_MODE: mode });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
  }

  afterEach(async () => {
    await context.close();
  });

  const list = async (client: ApiClient) => ((await client.request('GET', '/api/books')).body as { items: Book[] }).items;
  const add = async (client: ApiClient, title: string) =>
    (await client.upload(await buildEpub({ title, chapterText: title }), `${title}.epub`)).body as Book;

  it('mode séparé : un livre partagé est lisible mais non modifiable, puis retiré', async () => {
    await start('private');
    const book = await add(admin, 'Prêt');
    expect(await list(member)).toHaveLength(0);

    const share = (shared: boolean) => admin.request('PATCH', `/api/books/${book.id}/share`, { json: { shared } });
    expect((await share(true)).status).toBeLessThan(300);
    const received = (await list(member))[0]!;
    const url = `/api/books/${received.id}`;
    expect((await member.request('GET', `${url}/file`)).status).toBe(200);
    expect((await member.request('PATCH', `${url}/status`, { json: { status: 'read' } })).status).toBe(200);
    expect((await member.request('PATCH', url, { json: { title: 'Autre' } })).status).toBe(403);
    expect((await member.request('PATCH', `${url}/share`, { json: { shared: true } })).status).toBe(403);
    expect((await member.request('DELETE', url)).status).toBe(403);

    await share(false);
    expect((await member.request('GET', url)).status).toBe(404);
    expect((await member.request('GET', `${url}/file`)).status).toBe(404);
    await share(true);
    // Même identifiant et même statut au retour.
    expect((await member.request('GET', url)).body).toMatchObject({ status: 'read' });
  });

  it('mode commun : tout le monde lit et corrige, seul l’ajouteur ou un admin supprime', async () => {
    await start('shared');
    const book = await add(member, 'Commun');
    const seen = (await list(admin))[0]!;
    expect((await admin.request('PATCH', `/api/books/${seen.id}`, { json: { title: 'Corrigé' } })).status).toBe(200);
    expect((await list(member))[0]!.title).toBe('Corrigé');

    const mine = await add(admin, 'À l’admin');
    const theirs = (await list(member)).find((item) => item.title === mine.title)!;
    expect((await member.request('DELETE', `/api/books/${theirs.id}`)).status).toBe(403);

    expect((await admin.request('DELETE', `/api/books/${seen.id}`)).status).toBe(204);
    expect((await list(member)).map((item) => item.id)).not.toContain(book.id);
    expect(readdirSync(context.config.booksDir)).toHaveLength(2);
  });

  it('repasser en mode séparé rend à chacun sa bibliothèque', async () => {
    await start('shared');
    await add(member, 'Seul');
    expect(await list(admin)).toHaveLength(1);
    context.db.prepare("UPDATE library_mode SET mode = 'private'").run();
    expect(await list(admin)).toHaveLength(0);
    expect(await list(member)).toHaveLength(1);
  });
});
