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
import { md5String } from '../src/epub/hash.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface Listed {
  id: number;
  progress: { percentage: number; device: string } | null;
}

describe('progression dans la liste des livres', () => {
  let context: TestContext;
  let member: ApiClient;
  let adminKey: string;
  const ids: number[] = [];

  beforeAll(async () => {
    context = await createTestContext({ OPDS_ALLOW_HTTP: 'true' });
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    const generated = await admin.request('POST', '/api/auth/sync-key', { json: { password: ADMIN_PASSWORD } });
    adminKey = md5String((generated.body as { sync_key: string }).sync_key);
    for (const n of [1, 2, 3]) {
      const epub = await buildEpub({ title: `Liste ${n}`, chapterText: `liste-${n}` });
      ids.push(((await member.upload(epub)).body as { id: number }).id);
    }
  });

  afterAll(() => context.close());

  const hashes = (id: number) =>
    context.db.prepare('SELECT hash_md5, partial_md5 FROM document_hashes WHERE book_id = ?').get(id) as {
      hash_md5: string;
      partial_md5: string;
    };

  async function push(document: string, percentage: number, device: string, user = MEMBER_USER, key = md5String(MEMBER_PASSWORD)) {
    const response = await fetch(`${context.baseUrl}/syncs/progress`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-auth-user': user, 'x-auth-key': key },
      body: JSON.stringify({ document, progress: '1', percentage, device, device_id: device }),
    });
    expect(response.status).toBe(200);
  }

  const list = async () => ((await member.request('GET', '/api/books')).body as { items: Listed[] }).items;
  const listed = async (id: number) => (await list()).find((book) => book.id === id)!.progress;

  it('vaut null sans progression', async () => {
    expect((await list()).map((book) => book.progress)).toEqual([null, null, null]);
  });

  it('retient l’envoi le plus récent parmi les empreintes du livre, comme la fiche', async () => {
    const [first, second] = ids as [number, number];
    await push(hashes(first).hash_md5, 0.2, 'A');
    await push(hashes(first).partial_md5, 0.6, 'B');
    await push(hashes(second).partial_md5, 0.4, 'C');
    for (const id of [first, second]) {
      const detail = (await member.request('GET', `/api/books/${id}`)).body as Listed;
      expect(await listed(id)).toEqual(detail.progress);
    }
    expect(await listed(first)).toMatchObject({ percentage: 0.6, device: 'B' });
    expect(await listed(second)).toMatchObject({ percentage: 0.4, device: 'C' });
  });

  it('ne montre jamais la progression d’un autre compte', async () => {
    const third = ids[2]!;
    await push(hashes(third).partial_md5, 0.9, 'admin', ADMIN_USER, adminKey);
    expect(await listed(third)).toBeNull();
  });
});
