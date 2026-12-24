import { readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { purgeBook } from '../src/trash.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface Book {
  id: number;
  title: string;
}

describe('Un même fichier chez deux comptes', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let epub: Buffer;

  beforeEach(async () => {
    context = await createTestContext();
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    epub = await buildEpub({ title: 'Commun', chapterText: 'commun' });
  });

  afterEach(async () => {
    await context.close();
  });

  const files = () => readdirSync(context.config.booksDir).length;
  const upload = async (client: ApiClient) => (await client.upload(epub, 'c.epub')).body as Book;

  it('est stocké une fois, sans donner accès à l’entrée de l’autre', async () => {
    const theirs = await upload(admin);
    const added = await member.upload(epub, 'c.epub');
    expect(added.status).toBe(201);
    const mine = added.body as Book;
    expect(mine.id).not.toBe(theirs.id);
    expect(files()).toBe(1);
    for (const url of [`/api/books/${theirs.id}`, `/api/books/${theirs.id}/file`]) {
      expect((await member.request('GET', url)).status).toBe(404);
    }
    expect((await member.request('PATCH', `/api/books/${theirs.id}`, { json: { title: 'Volé' } })).status).toBe(404);
    expect((await member.upload(epub, 'c.epub')).status).toBe(409);
  });

  it('partage la fiche, pas l’état personnel', async () => {
    const theirs = await upload(admin);
    const mine = await upload(member);
    await member.request('PATCH', `/api/books/${mine.id}`, { json: { title: 'Titre corrigé' } });
    await member.request('PATCH', `/api/books/${mine.id}`, { json: { status: 'read' } });
    const other = (await admin.request('GET', `/api/books/${theirs.id}`)).body as Book & { status: string };
    expect(other.title).toBe('Titre corrigé');
    expect(other.status).toBe('to_read');
    // Le fichier d'origine reste reconnu après la correction.
    expect((await admin.upload(epub, 'c.epub')).status).toBe(409);
    expect(files()).toBe(1);
  });

  it('n’efface le fichier qu’au dernier détenteur', async () => {
    const theirs = await upload(admin);
    const mine = await upload(member);
    const deps = { books: context.books, booksDir: context.config.booksDir, coversDir: context.config.coversDir };
    // La purge manuelle est réservée aux administrateurs, sur leur propre corbeille.
    await admin.request('DELETE', `/api/books/${theirs.id}`);
    expect((await admin.request('DELETE', `/api/trash/${theirs.id}`)).status).toBe(204);
    expect(files()).toBe(1);
    expect((await member.request('GET', `/api/books/${mine.id}/file`)).status).toBe(200);
    await member.request('DELETE', `/api/books/${mine.id}`);
    expect(purgeBook(deps, { id: mine.id })).toBe(true);
    expect(files()).toBe(0);
  });

  it('survit à la suppression d’un des deux comptes', async () => {
    const theirs = await upload(admin);
    await upload(member);
    expect((await admin.request('DELETE', `/api/users/${context.memberId}?books=delete`)).status).toBe(204);
    expect(files()).toBe(1);
    expect((await admin.request('GET', `/api/books/${theirs.id}/file`)).status).toBe(200);
    expect(context.db.pragma('foreign_key_check')).toEqual([]);
  });

  it('accepte deux envois simultanés', async () => {
    const [a, b] = await Promise.all([admin.upload(epub, 'c.epub'), member.upload(epub, 'c.epub')]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(files()).toBe(1);
  });
});
