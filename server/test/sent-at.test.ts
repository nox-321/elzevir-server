import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  sync_enabled: boolean;
  sent_at: string | null;
  updated_at: string;
}

const KOREADER = 'KOReader/2026.07.1 (PBInkPad4; Linux; arm)';

describe('« envoyé à la liseuse »', () => {
  let context: TestContext;
  let member: ApiClient;
  let sequence = 0;

  beforeAll(async () => {
    context = await createTestContext({ OPDS_ALLOW_HTTP: 'true' });
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
  });

  afterAll(() => context.close());

  async function syncedBook(): Promise<number> {
    sequence += 1;
    const epub = await buildEpub({ title: `Envoi ${sequence}`, chapterText: `envoi-${sequence}` });
    const { id } = (await member.upload(epub)).body as BookJson;
    await member.request('PATCH', `/api/books/${id}/sync`, { json: { enabled: true } });
    for (const table of ['books', 'library_entries']) context.db.prepare(`UPDATE ${table} SET updated_at = '2000-01-01 00:00:00' WHERE id = ?`).run(id);
    return id;
  }

  async function download(id: number, options: { method?: string; agent?: string; user?: string; password?: string } = {}) {
    const { method = 'GET', agent = KOREADER, user = MEMBER_USER, password = MEMBER_PASSWORD } = options;
    const response = await fetch(`${context.baseUrl}/opds/download/${id}.epub`, {
      method,
      headers: { authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`, 'user-agent': agent },
    });
    await response.arrayBuffer();
    // Le marquage a lieu sur `finish`, qui peut suivre de peu la fin de lecture côté client.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return response.status;
  }

  const get = async (id: number) => (await member.request('GET', `/api/books/${id}`)).body as BookJson;

  it('décoche le livre après un téléchargement complet par KOReader, sans toucher updated_at', async () => {
    const id = await syncedBook();
    expect(await get(id)).toMatchObject({ sync_enabled: true, sent_at: null });
    expect(await download(id)).toBe(200);
    const book = await get(id);
    expect(book).toMatchObject({ sync_enabled: false, updated_at: '2000-01-01 00:00:00' });
    expect(book.sent_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(await download(id)).toBe(404);
  });

  it.each([
    ['HEAD', { method: 'HEAD' }],
    ['un navigateur', { agent: 'Mozilla/5.0' }],
    ['un mauvais mot de passe', { password: 'faux mot de passe' }],
  ])('ne change rien après %s', async (_label, options) => {
    const id = await syncedBook();
    await download(id, options);
    expect(await get(id)).toMatchObject({ sync_enabled: true, sent_at: null });
  });

  it('ignore le téléchargement d’un autre compte', async () => {
    const id = await syncedBook();
    expect(await download(id, { user: ADMIN_USER, password: ADMIN_PASSWORD })).toBe(404);
    expect(context.books.markSent(context.adminId, id)).toBe(false);
    expect(await get(id)).toMatchObject({ sync_enabled: true, sent_at: null });
  });

  it('remet le livre dans le flux quand on le recoche, en gardant la date', async () => {
    const id = await syncedBook();
    await download(id);
    const { sent_at: sentAt } = await get(id);
    await member.request('PATCH', `/api/books/${id}/sync`, { json: { enabled: true } });
    expect(await get(id)).toMatchObject({ sync_enabled: true, sent_at: sentAt });
    expect(await download(id)).toBe(200);
  });
});
