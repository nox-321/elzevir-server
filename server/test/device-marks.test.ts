import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AttemptLimiter } from '../src/auth/bruteforce.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { FakeDevice, deviceId, partialOf } from './helpers/device.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface Shelves {
  enabled: boolean;
  state: string;
  shelves: Array<{ id: number; name: string; books: Array<{ files: string[] }> }>;
}
type Marks = Array<{ files: string[]; read_at?: number; rating?: { set: number | null; was: number | null } }>;

describe('Étagères, état et note du site vers la liseuse', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let device: FakeDevice;
  const ids: number[] = [];
  const files: string[] = [];

  beforeEach(async () => {
    const free = () => new AttemptLimiter(5_000);
    context = await createTestContext({ TRUST_PROXY: '1' }, { deviceShelvesLimiter: free(), deviceMarksLimiter: free(), inventoryLimiter: free(), journalLimiters: { annotations: free(), statistics: free(), reviews: free() } });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    ids.length = files.length = 0;
    for (const title of ['Alpha', 'Bravo', 'Charlie']) {
      const { id } = (await admin.upload(await buildEpub({ title }), `${title}.epub`)).body as { id: number };
      ids.push(id);
      files.push(partialOf(context, id));
    }
    device = await FakeDevice.pair(context, admin, ADMIN_USER, 1);
  });
  afterEach(() => context.close());

  const shelves = async (from = device) => (await from.call<Shelves>('GET', '/device/shelves')).body;
  const marks = async (from = device) => (await from.call<{ books: Marks }>('GET', '/device/marks')).body.books;
  const rate = (rating: number | null, id = ids[0]!) => admin.request('PUT', `/api/books/${id}/review`, { json: { rating } });
  const send = async (rating: number | null, from = device, file = files[0]!) =>
    expect((await from.call('PUT', '/device/reviews', { format: 1, device_id: deviceId(from.n), books: [{ partial_md5: file, rating }] })).status).toBe(200);
  /** Le temps passe : tout ce qui est enregistré a une heure de plus. */
  const later = () => {
    context.db.exec('UPDATE library_entries SET rating_at = rating_at - 3600, read_on_site_at = read_on_site_at - 3600');
    context.db.exec('UPDATE device_reviews SET rating_at = rating_at - 3600');
  };
  const ratings = async (from = device) => (await marks(from)).flatMap(({ rating }) => rating ?? []);

  it('étagères rangées à la main et automatiques, dans l’ordre du site, réduites à ce que la liseuse a', async () => {
    const make = async (json: object) => ((await admin.request('POST', '/api/shelves', { json })).body as { id: number }).id;
    const manual = await make({ name: 'Vacances' });
    const automatic = await make({ name: 'À lire', rule: { status: 'to_read' } });
    const empty = await make({ name: 'Vide' });
    for (const id of [ids[2], ids[0], ids[1]]) await admin.request('POST', `/api/shelves/${manual}/books`, { json: { book_id: id } });
    await device.inventory([files[0]!, files[2]!, 'f'.repeat(32)]);
    const first = await shelves();
    const [a, c] = [{ files: [files[0]] }, { files: [files[2]] }];
    expect(first).toMatchObject({
      enabled: true,
      shelves: [
        { id: manual, name: 'Vacances', books: [c, a] },
        { id: automatic, name: 'À lire', books: [a, c] },
        { id: empty, name: 'Vide', books: [] },
      ],
    });
    expect((await shelves()).state).toBe(first.state);
    await admin.request('PATCH', `/api/shelves/${manual}`, { json: { name: 'Été' } });
    await admin.request('PATCH', `/api/books/${ids[0]}/status`, { json: { status: 'read' } });
    const next = await shelves();
    expect(next.state).not.toBe(first.state);
    expect(next.shelves).toMatchObject([{ id: manual, name: 'Été', books: [c, a] }, { id: automatic, books: [c] }, { books: [] }]);

    expect((await admin.request('PATCH', '/api/auth/me', { json: { shelves_to_device: false } })).status).toBe(200);
    expect(await shelves()).toMatchObject({ enabled: false, shelves: [] });
  });

  it('chaque compte n’a que ses étagères et ses avis, même pour un livre partagé', async () => {
    await admin.request('PATCH', `/api/books/${ids[0]}/share`, { json: { shared: true } });
    const shelf = ((await admin.request('POST', '/api/shelves', { json: { name: 'Privée' } })).body as { id: number }).id;
    await admin.request('POST', `/api/shelves/${shelf}/books`, { json: { book_id: ids[0] } });
    await rate(5);
    await admin.request('PATCH', `/api/books/${ids[0]}/status`, { json: { status: 'read' } });
    const theirs = await FakeDevice.pair(context, member, MEMBER_USER, 2);
    await theirs.inventory([files[0]!]);
    expect([(await shelves(theirs)).shelves, await marks(theirs)]).toEqual([[], []]);
    const entry = ((await member.request('GET', '/api/books')).body as { items: Array<{ id: number }> }).items[0]!.id;
    await member.request('PATCH', `/api/books/${entry}/status`, { json: { status: 'read' } });
    expect(await marks(theirs)).toEqual([{ files: [files[0]], read_at: expect.any(Number) as unknown }]);
    await admin.request('PATCH', `/api/books/${ids[0]}/share`, { json: { shared: false } });
    expect(await marks(theirs)).toEqual([]);
  });

  it('« lu » : donné sur le site ou fini dans le lecteur web, jamais ce que la liseuse a fini elle-même', async () => {
    await device.inventory(files);
    const status = (id: number, value: string) => admin.request('PATCH', `/api/books/${id}/status`, { json: { status: value } });
    await status(ids[0]!, 'read');
    await admin.request('PUT', `/api/books/${ids[1]}/progress`, { json: { percentage: 1, locator: { href: 'a.xhtml', progression: 1, cfi: 'epubcfi(/6/2)' } } });
    context.db.prepare("UPDATE library_entries SET status = 'read', status_source = 'kosync' WHERE id = ?").run(ids[2]);
    const found = await marks();
    expect(found.map(({ files: copies }) => copies)).toEqual([[files[0]], [files[1]]]);
    later();
    // Redire « lu » n'est pas le redire à la liseuse.
    const before = (await marks())[0]!.read_at;
    await status(ids[0]!, 'reading');
    expect(await marks()).toHaveLength(1);
    await status(ids[0]!, 'read');
    expect((await marks())[0]!.read_at).toBeGreaterThan(before!);
  });

  it('note : la plus récente l’emporte, dans les deux sens, et la liste se vide une fois reçue', async () => {
    await device.inventory(files);
    await send(null);
    await rate(4);
    expect(await marks()).toEqual([{ files: [files[0]], rating: { set: 4, was: null } }]);
    await send(4);
    expect(await marks()).toEqual([]);
    later();
    // Changée sur la liseuse : elle ne redescend pas.
    await send(2);
    expect((await admin.request('GET', `/api/books/${ids[0]}`)).body).toMatchObject({ rating: 2 });
    expect(await marks()).toEqual([]);
    later();
    await rate(null);
    expect(await ratings()).toEqual([{ set: null, was: 2 }]);
    // Changée sur la liseuse avant qu'elle ait reçu la suppression.
    await send(3);
    expect((await admin.request('GET', `/api/books/${ids[0]}`)).body).toMatchObject({ rating: 3 });
    expect(await marks()).toEqual([]);
  });

  it('premier envoi d’une liseuse : la note du site l’emporte sur la sienne, sans date, et redescend', async () => {
    await device.inventory(files);
    await rate(5);
    later();
    await send(3);
    expect((await admin.request('GET', `/api/books/${ids[0]}`)).body).toMatchObject({ rating: 5 });
    expect(await marks()).toEqual([{ files: [files[0]], rating: { set: 5, was: 3 } }]);
    // Renvoyée telle quelle avant d'avoir reçu l'autre : rien ne change.
    await send(3);
    expect(await ratings()).toEqual([{ set: 5, was: 3 }]);
    // Une autre liseuse, sans note, la reçoit aussi.
    const two = await FakeDevice.pair(context, admin, ADMIN_USER, 2);
    await two.inventory([files[0]!]);
    expect(await ratings(two)).toEqual([{ set: 5, was: null }]);
    // Reçue par la première, la liste se vide ; changée ensuite sur elle, elle l'emporte.
    await send(5);
    expect(await marks()).toEqual([]);
    later();
    await send(2);
    expect((await admin.request('GET', `/api/books/${ids[0]}`)).body).toMatchObject({ rating: 2 });
    expect(await marks()).toEqual([]);
  });

  it('note déjà changée sur la liseuse quand celle du site va descendre : la sienne l’emporte', async () => {
    await device.inventory(files);
    await rate(5);
    await send(3);
    await send(1);
    expect((await admin.request('GET', `/api/books/${ids[0]}`)).body).toMatchObject({ rating: 1 });
    expect(await marks()).toEqual([]);
  });

  it('se coupe par un réglage ; refuse une demande sans liseuse', async () => {
    await device.inventory(files);
    await rate(4);
    await admin.request('PATCH', '/api/auth/me', { json: { marks_to_device: false } });
    expect((await device.call('GET', '/device/marks')).body).toEqual({ format: 1, enabled: false, books: [] });
    const password = new FakeDevice(context, ADMIN_USER, ADMIN_PASSWORD, 1);
    for (const path of ['/device/shelves', '/device/marks']) {
      expect((await password.call('GET', path)).status).toBe(400);
      expect((await password.call('GET', `${path}?device_id=${deviceId(1)}`)).status).toBe(200);
    }
    expect((await device.call('GET', '/device/info')).body).toMatchObject({ features: ['library', 'positions', 'highlights', 'shelves', 'marks'] });
  });
});
