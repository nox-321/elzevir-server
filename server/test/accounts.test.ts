import { readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface Account {
  id: number;
  username: string;
  role: string;
  temporary_password: string;
}

describe('Gestion des comptes', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
  });

  afterEach(async () => {
    await context.close();
  });

  const opds = async (username: string, password: string) =>
    (await fetch(`${context.baseUrl}/opds/`, { headers: { 'x-forwarded-proto': 'https', authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` } }))
      .status;

  it('est réservée aux administrateurs', async () => {
    const calls: Array<[string, string]> = [
      ['GET', '/api/users'],
      ['POST', '/api/users'],
      ['PATCH', `/api/users/${context.adminId}`],
      ['POST', `/api/users/${context.adminId}/reset-password`],
      ['DELETE', `/api/users/${context.adminId}`],
    ];
    for (const [method, url] of calls) {
      expect((await member.request(method, url)).status).toBe(403);
      expect((await new ApiClient(context.baseUrl).request(method, url)).status).toBe(401);
    }
  });

  it('impose de changer le mot de passe temporaire avant tout autre accès', async () => {
    const created = await admin.request('POST', '/api/users', { json: { username: 'nouveau' } });
    expect(created.status).toBe(201);
    const account = created.body as Account;
    expect(account.role).toBe('member');
    expect(JSON.stringify((await admin.request('GET', '/api/users')).body)).not.toContain(account.temporary_password);
    expect((await admin.request('POST', '/api/users', { json: { username: 'NOUVEAU' } })).status).toBe(409);

    const client = new ApiClient(context.baseUrl);
    expect((await client.login('nouveau', account.temporary_password)).body).toMatchObject({ must_change_password: true });
    expect((await client.request('GET', '/api/books')).status).toBe(403);
    expect((await client.request('PATCH', '/api/auth/me', { json: { language: 'en' } })).status).toBe(403);
    expect(await opds('nouveau', account.temporary_password)).toBe(403);
    const change = (next: string) => client.request('POST', '/api/auth/password', { json: { current: account.temporary_password, next } });
    expect((await change(account.temporary_password)).status).toBe(400);
    expect((await change('une autre phrase vraiment longue')).status).toBeLessThan(300);
    await client.login('nouveau', 'une autre phrase vraiment longue');
    expect((await client.request('GET', '/api/books')).status).toBe(200);
    expect(await opds('nouveau', 'une autre phrase vraiment longue')).toBe(200);
  });

  it('une réinitialisation ferme les sessions et invalide l’ancien mot de passe', async () => {
    const reset = await admin.request('POST', `/api/users/${context.memberId}/reset-password`);
    expect(reset.status).toBe(200);
    expect((await member.request('GET', '/api/books')).status).toBe(401);
    expect((await member.login(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(401);
    expect(await opds(MEMBER_USER, MEMBER_PASSWORD)).toBe(401);
    expect((await member.login(MEMBER_USER, (reset.body as Account).temporary_password)).status).toBe(200);
  });

  it('change le rôle immédiatement et protège son propre compte', async () => {
    for (const [method, url] of [
      ['PATCH', `/api/users/${context.adminId}`],
      ['POST', `/api/users/${context.adminId}/reset-password`],
      ['DELETE', `/api/users/${context.adminId}`],
    ] as const) {
      expect((await admin.request(method, url, { json: { role: 'member' } })).status).toBe(409);
    }
    await admin.request('PATCH', `/api/users/${context.memberId}`, { json: { role: 'admin' } });
    expect((await member.request('GET', '/api/users')).status).toBe(200);
    await admin.request('PATCH', `/api/users/${context.memberId}`, { json: { role: 'member' } });
    expect((await member.request('GET', '/api/users')).status).toBe(403);
  });

  for (const books of ['transfer', 'delete'] as const) {
    it(`supprime un compte, livres en corbeille compris (${books})`, async () => {
      const first = (await member.upload(await buildEpub({ title: 'Un', chapterText: 'un' }), 'u.epub')).body as { id: number };
      await member.upload(await buildEpub({ title: 'Deux', chapterText: 'deux' }), 'd.epub');
      await member.request('DELETE', `/api/books/${first.id}`);

      expect((await admin.request('DELETE', `/api/users/${context.memberId}?books=${books}`)).status).toBe(204);
      expect((await member.request('GET', '/api/books')).status).toBe(401);

      const kept = books === 'transfer' ? 1 : 0;
      expect((await admin.request('GET', '/api/books')).body).toMatchObject({ total: kept });
      expect((await admin.request('GET', '/api/trash')).body).toHaveLength(kept);
      expect(readdirSync(context.config.booksDir)).toHaveLength(kept * 2);
      expect(context.db.pragma('foreign_key_check')).toEqual([]);
    });
  }
});
