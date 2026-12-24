import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

describe('Accusé de réception de la liseuse', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let bookId: number;
  let hash: string;

  beforeAll(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    bookId = ((await admin.upload(await buildEpub({ title: 'Reçu', chapterText: 'ack' }), 'r.epub')).body as { id: number }).id;
    hash = context.db.prepare<[], { partial_md5: string }>('SELECT partial_md5 FROM document_hashes WHERE is_current = 1').get()!.partial_md5;
  });

  afterAll(async () => {
    await context.close();
  });

  const basic = (user: string, password: string) => ({
    authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
    'x-forwarded-proto': 'https',
  });

  const state = () =>
    context.db
      .prepare<[number], { sync_enabled: number; sent_at: string | null }>('SELECT sync_enabled, sent_at FROM library_entries WHERE id = ?')
      .get(bookId)!;

  const flag = () => context.db.prepare('UPDATE library_entries SET sync_enabled = 1, sent_at = NULL WHERE id = ?').run(bookId);

  async function download(extra: Record<string, string>) {
    const response = await fetch(`${context.baseUrl}/opds/download/${bookId}.epub`, {
      headers: { ...basic(ADMIN_USER, ADMIN_PASSWORD), 'user-agent': 'KOReader/2026.07.1', ...extra },
    });
    await response.arrayBuffer();
    // `finish` peut suivre la dernière donnée reçue par le client.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return response.status;
  }

  async function acknowledge(books: unknown, user = ADMIN_USER, password = ADMIN_PASSWORD) {
    const response = await fetch(`${context.baseUrl}/device/received`, {
      method: 'POST',
      headers: { ...basic(user, password), 'content-type': 'application/json' },
      body: JSON.stringify({ format: 1, books }),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  }

  it('garde le livre coché tant que le module n’a pas confirmé', async () => {
    flag();
    expect(await download({ 'x-elzevir-ack': '1' })).toBe(200);
    expect(state()).toEqual({ sync_enabled: 1, sent_at: null });
    expect(await acknowledge([hash.toUpperCase(), hash])).toEqual({ status: 200, body: { received: 1 } });
    const after = state();
    expect(after.sync_enabled).toBe(0);
    expect(after.sent_at).not.toBeNull();
    await acknowledge([hash]);
    expect(state()).toEqual(after);
  });

  it('décoche comme avant sans l’en-tête', async () => {
    flag();
    expect(await download({})).toBe(200);
    expect(state().sync_enabled).toBe(0);
  });

  it('ne touche pas au livre d’un autre compte et ne le révèle pas', async () => {
    flag();
    const unknown = 'b'.repeat(32);
    expect(await acknowledge([hash], MEMBER_USER, MEMBER_PASSWORD)).toEqual(await acknowledge([unknown], MEMBER_USER, MEMBER_PASSWORD));
    expect(state().sync_enabled).toBe(1);
  });

  it('refuse un contenu ou un mot de passe invalide', async () => {
    flag();
    expect((await acknowledge(['xyz'])).status).toBe(400);
    expect((await acknowledge(Array.from({ length: 5001 }, () => hash))).status).toBe(400);
    expect((await acknowledge([hash], ADMIN_USER, 'faux mot de passe')).status).toBe(401);
    expect(state().sync_enabled).toBe(1);
  });
});
