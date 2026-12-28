import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

describe('Inventaire de la liseuse', () => {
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
    bookId = ((await admin.upload(await buildEpub({ title: 'Présent', chapterText: 'inv' }), 'p.epub')).body as { id: number }).id;
    hash = context.db.prepare<[], { partial_md5: string }>('SELECT partial_md5 FROM document_hashes WHERE is_current = 1').get()!.partial_md5;
  });

  afterAll(async () => {
    await context.close();
  });

  async function send(books: unknown, user = ADMIN_USER, password = ADMIN_PASSWORD) {
    const response = await fetch(`${context.baseUrl}/device/inventory`, {
      method: 'PUT',
      headers: {
        authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
        'content-type': 'application/json',
        'x-forwarded-proto': 'https',
      },
      body: JSON.stringify({ format: 1, device: 'Vivlio', books }),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  }

  const titles = async (client: ApiClient, filter: string) =>
    ((await client.request('GET', `/api/books?device=${filter}`)).body as { items: Array<{ id: number }> }).items.map((book) => book.id);

  it('reconnaît les livres du compte, puis remplace l’inventaire', async () => {
    const unknown = 'a'.repeat(32);
    expect(await send([hash, hash.toUpperCase(), unknown])).toEqual({ status: 200, body: { received: 2, matched: 1, unknown: 1, unknown_books: [unknown], removed_books: [], book_ids: { [hash]: bookId } } });
    expect(await titles(admin, 'present')).toEqual([bookId]);
    expect((await send([])).body).toEqual({ received: 0, matched: 0, unknown: 0, unknown_books: [], removed_books: [], book_ids: {} });
    expect(await titles(admin, 'present')).toEqual([]);
    expect(await titles(admin, 'absent')).toEqual([bookId]);
  });

  it('ne reconnaît rien du livre privé d’un autre compte', async () => {
    expect((await send([hash], MEMBER_USER, MEMBER_PASSWORD)).body).toEqual({ received: 1, matched: 0, unknown: 1, unknown_books: [hash], removed_books: [], book_ids: {} });
  });

  it('rattache chaque version d’un livre à l’identifiant de son adresse de téléchargement', async () => {
    const id = ((await admin.upload(await buildEpub({ title: 'Avant', chapterText: 'ids' }), 'v.epub')).body as { id: number }).id;
    const versions = () =>
      context.db
        .prepare<[number], { partial_md5: string }>(
          'SELECT h.partial_md5 FROM document_hashes h JOIN library_entries e ON e.book_id = h.book_id WHERE e.id = ? ORDER BY h.rowid',
        )
        .all(id)
        .map((row) => row.partial_md5);
    expect((await admin.request('PATCH', `/api/books/${id}`, { json: { title: 'Après' } })).status).toBe(200);
    await admin.request('PATCH', `/api/books/${id}/sync`, { json: { enabled: true } });
    const [before, after] = versions();
    expect(after).not.toBe(before);
    expect((await send([before, after, hash])).body).toMatchObject({ book_ids: { [before!]: id, [after!]: id, [hash]: bookId } });
    const feed = await fetch(`${context.baseUrl}/opds/recent`, {
      headers: { authorization: `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64')}`, 'x-forwarded-proto': 'https' },
    });
    expect(await feed.text()).toContain(`/opds/download/${id}.epub`);
    expect((await send([before, after], MEMBER_USER, MEMBER_PASSWORD)).body).toMatchObject({ matched: 0, book_ids: {} });

    await admin.request('DELETE', `/api/books/${id}`);
    expect((await send([before, after])).body).toMatchObject({ book_ids: {} });
  });

  it('donne à chaque compte son propre identifiant', async () => {
    const id = ((await admin.upload(await buildEpub({ title: 'Partagé', chapterText: 'part' }), 's.epub')).body as { id: number }).id;
    const shared = context.db
      .prepare<[number], { partial_md5: string }>('SELECT h.partial_md5 FROM document_hashes h JOIN library_entries e ON e.book_id = h.book_id WHERE e.id = ?')
      .get(id)!.partial_md5;
    await admin.request('PATCH', `/api/books/${id}/share`, { json: { shared: true } });
    const list = (await member.request('GET', '/api/books')).body as { items: Array<{ id: number; title: string }> };
    const own = list.items.find((book) => book.title === 'Partagé');
    expect(own).toBeDefined();
    expect(own!.id).not.toBe(id);
    expect((await send([shared])).body).toMatchObject({ book_ids: { [shared]: id } });
    expect((await send([shared], MEMBER_USER, MEMBER_PASSWORD)).body).toMatchObject({ book_ids: { [shared]: own!.id } });
  });

  it('n’attribue pas une empreinte commune à deux livres', async () => {
    const second = ((await admin.upload(await buildEpub({ title: 'Jumeau', chapterText: 'jumeau' }), 'j.epub')).body as { id: number }).id;
    context.db
      .prepare('UPDATE document_hashes SET partial_md5 = ? WHERE book_id = (SELECT book_id FROM library_entries WHERE id = ?)')
      .run(hash, second);
    expect((await send([hash])).body).toEqual({ received: 1, matched: 1, unknown: 0, unknown_books: [], removed_books: [], book_ids: {} });
    await admin.request('DELETE', `/api/books/${second}`);
  });

  it('ne change pas l’envoi à la liseuse', async () => {
    const state = () => context.db.prepare('SELECT sync_enabled, sent_at FROM library_entries WHERE id = ?').get(bookId);
    const before = state();
    await send([hash]);
    expect(state()).toEqual(before);
  });

  it('distingue les livres à envoyer de ceux qui sont sur la liseuse', async () => {
    await send([hash]);
    await admin.request('PATCH', `/api/books/${bookId}/sync`, { json: { enabled: true } });
    // Un livre déjà sur la liseuse que l'on renvoie est dans les deux listes.
    expect(await titles(admin, 'pending')).toEqual([bookId]);
    expect(await titles(admin, 'present')).toEqual([bookId]);
    await admin.request('PATCH', `/api/books/${bookId}/sync`, { json: { enabled: false } });
    expect(await titles(admin, 'pending')).toEqual([]);
    expect(await titles(admin, 'present')).toEqual([bookId]);
  });

  it('se fie à l’envoi tant qu’aucun inventaire ne l’a suivi, et connaît alors la liseuse', async () => {
    const id = ((await member.upload(await buildEpub({ title: 'Sans module', chapterText: 'opds' }), 'o.epub')).body as { id: number }).id;
    context.db.prepare('DELETE FROM device_inventories WHERE user_id = ?').run(context.memberId);
    const detail = async () => (await member.request('GET', `/api/books/${id}`)).body as { on_device: boolean; has_device: boolean };
    const inList = async () => {
      const { items, has_device } = (await member.request('GET', '/api/books')).body as { items: Array<{ id: number; on_device: boolean }>; has_device: boolean };
      return { on_device: items.find((book) => book.id === id)!.on_device, has_device };
    };
    expect(await detail()).toMatchObject({ on_device: false, has_device: false });
    expect(await inList()).toEqual({ on_device: false, has_device: false });

    context.db.prepare("UPDATE library_entries SET sent_at = datetime('now', '-1 minute') WHERE id = ?").run(id);
    expect(await detail()).toMatchObject({ on_device: true, has_device: true });
    expect(await inList()).toEqual({ on_device: true, has_device: true });
    expect(await titles(member, 'present')).toEqual([id]);

    // L'inventaire suivant ne le contient pas : il a été effacé de la liseuse.
    await send([], MEMBER_USER, MEMBER_PASSWORD);
    expect(await titles(member, 'present')).toEqual([]);
    expect(await titles(member, 'absent')).toContain(id);
    expect(await detail()).toMatchObject({ on_device: false, has_device: true });
  });

  it('refuse un contenu ou un mot de passe invalide', async () => {
    expect((await send(['xyz'])).status).toBe(400);
    expect((await send(Array.from({ length: 5001 }, () => hash))).status).toBe(400);
    expect((await send([], ADMIN_USER, 'faux mot de passe')).status).toBe(401);
  });
});
