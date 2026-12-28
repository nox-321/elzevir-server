import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { md5String } from '../src/epub/hash.js';
import { OPEN_DAYS } from '../src/repos/sends.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

const HTTPS = { 'x-forwarded-proto': 'https' };
const MIGRATIONS_DIR = fileURLToPath(new URL('../src/migrations', import.meta.url));
const deviceId = (n: number) => n.toString(16).padStart(32, '0');

interface Listed {
  id: number;
  sync_enabled: boolean;
  on_device: boolean;
  send_targets: Array<{ id: number; pending: boolean; queued_at: number | null; received_at: number | null }>;
}

describe('Envoi ciblé par liseuse', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let count: number;

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    count = 0;
  });
  afterEach(() => context.close());

  async function add(client = admin, series?: { name: string; index: number }): Promise<number> {
    count += 1;
    const epub = await buildEpub({ title: `Livre ${count}`, chapterText: `texte ${count}`, ...(series && { series }) });
    const { status, body } = await client.upload(epub, `${count}.epub`);
    expect(status).toBe(201);
    return (body as { id: number }).id;
  }

  const post = (url: string, json: unknown, headers: Record<string, string> = {}, method = 'POST') =>
    fetch(`${context.baseUrl}${url}`, { method, headers: { 'content-type': 'application/json', ...HTTPS, ...headers }, body: JSON.stringify(json) });

  /** Liseuse : associée si `token` est donné, sinon réglée avec le mot de passe. */
  class Device {
    lastDownload = '';
    id = 0;
    constructor(readonly user: string, public password: string, readonly n = 0) {}

    get headers() {
      return {
        ...HTTPS,
        authorization: `Basic ${Buffer.from(`${this.user}:${this.password}`).toString('base64')}`,
        'user-agent': 'KOReader/2026.07.1',
      };
    }

    /** Premières adresses d'acquisition, puis adresses de téléchargement, du catalogue. */
    async catalog(feed = '/opds/recent'): Promise<Array<{ mark: string; href: string; book: number }>> {
      const response = await fetch(`${context.baseUrl}${feed}`, { headers: this.headers });
      expect(response.status).toBe(200);
      return (await response.text()).split('<entry>').slice(1).map((entry) => {
        const hrefs = [...entry.matchAll(/rel="http:\/\/opds-spec\.org\/acquisition" href="([^"]+)"/g)].map((match) => match[1] ?? '');
        const href = hrefs.at(-1) ?? '';
        return { mark: hrefs[0] ?? '', href, book: Number(/(\d+)\.epub$/.exec(href)?.[1]) };
      });
    }
    books = async () => (await this.catalog()).map(({ book }) => book);

    async download(book: number, ack: boolean): Promise<number> {
      const response = await fetch(`${context.baseUrl}/opds/download/${book}.epub`, { headers: { ...this.headers, ...(ack && { 'x-elzevir-ack': '1' }) } });
      await response.arrayBuffer();
      await new Promise((resolve) => setTimeout(resolve, 20));
      return response.status;
    }
    confirm = (...books: number[]) => post('/device/received', { format: 1, books: books.map(partialOf) }, this.headers);

    /** Module Elzevir : tout le catalogue, puis les accusés. */
    async sync(): Promise<number[]> {
      const books = await this.books();
      for (const book of books) expect(await this.download(book, true)).toBe(200);
      if (books.length > 0) expect((await this.confirm(...books)).status).toBe(200);
      return books;
    }

    /** Synchronisation de KOReader : du plus récent jusqu'au dernier livre déjà pris. */
    async nativeSync(): Promise<number[]> {
      const entries = await this.catalog();
      const known = entries.findIndex(({ mark }) => mark === this.lastDownload);
      const fresh = known < 0 ? entries : entries.slice(0, known);
      if (fresh[0]) this.lastDownload = fresh[0].mark;
      for (const { book } of fresh) expect(await this.download(book, false)).toBe(200);
      return fresh.map(({ book }) => book);
    }

    inventory = (books: number[]) =>
      post('/device/inventory', { format: 1, device: 'M', device_id: deviceId(this.n), name: `L${this.n}`, model: 'M', books: books.map(partialOf) }, this.headers, 'PUT');
    progress = (book: number, percentage: number) =>
      post('/syncs/progress', { document: partialOf(book), progress: 'x', percentage, device: 'M', device_id: 'K' },
        { ...HTTPS, 'x-auth-user': this.user, 'x-auth-key': md5String(this.password) }, 'PUT');
  }

  function partialOf(book: number): string {
    return context.db
      .prepare<[number], { md5: string }>(
        'SELECT h.partial_md5 AS md5 FROM document_hashes h JOIN library_entries e ON e.book_id = h.book_id WHERE e.id = ? AND h.is_current = 1',
      )
      .get(book)!.md5;
  }

  async function pair(n: number, client = admin, user = ADMIN_USER): Promise<Device> {
    const { code, poll_token } = (await (await post('/device/pair', { device_id: deviceId(n), name: `L${n}`, model: 'M' })).json()) as Record<string, string>;
    expect((await client.request('POST', '/api/device-pairings/confirm', { json: { code } })).status).toBe(200);
    const { token } = (await (await post('/device/pair/poll', { poll_token })).json()) as { token: string };
    const device = new Device(user, token, n);
    device.id = ((await client.request('GET', '/api/device-tokens')).body as Array<{ id: number }>).at(-1)!.id;
    return device;
  }
  const byPassword = () => new Device(ADMIN_USER, ADMIN_PASSWORD);

  const sync = (book: number, enabled: boolean, devices?: Device[], client = admin) =>
    client.request('PATCH', `/api/books/${book}/sync`, { json: { enabled, ...(devices && { devices: devices.map(({ id }) => id) }) } });
  const send = async (book: number, ...devices: Device[]) => {
    const { status, body } = await sync(book, true, devices.length > 0 ? devices : undefined);
    expect(status).toBe(200);
    return body as Listed;
  };
  const list = async (query = '', client = admin) =>
    (await client.request('GET', `/api/books?${query}`)).body as { items: Listed[]; send_devices: Array<{ id: number; name: string }>; send_choice: number[] | null };
  const find = async (book: number) => (await list()).items.find(({ id }) => id === book)!;
  const filtered = async (device: string) => (await list(`device=${device}`)).items.map(({ id }) => id).sort((a, b) => a - b);

  it('une cible : elle seule voit, télécharge et acquitte le livre', async () => {
    const [a, b, c] = [await pair(1), await pair(2), byPassword()];
    const book = await add();
    expect(await send(book, a)).toMatchObject({ sync_enabled: true, send_targets: [{ id: a.id, pending: true, received_at: null }] });
    expect(Math.abs((await find(book)).send_targets[0]!.queued_at! - Date.now() / 1000)).toBeLessThan(60);
    expect(await b.books()).toEqual([]);
    expect(await c.books()).toEqual([]);
    expect(await b.download(book, false)).toBe(404);
    expect(await c.download(book, false)).toBe(404);
    for (const feed of ['/opds/series', '/opds/authors', '/opds/status/to_read', '/opds/search?q=Livre']) {
      expect((await fetch(`${context.baseUrl}${feed}`, { headers: b.headers }).then((r) => r.text())).includes('<entry>')).toBe(false);
    }
    expect((await fetch(`${context.baseUrl}/opds/authors`, { headers: a.headers }).then((r) => r.text())).includes('<entry>')).toBe(true);
    await b.confirm(book);
    await c.confirm(book);
    expect((await find(book)).sync_enabled).toBe(true);
    expect(await a.sync()).toEqual([book]);
    const after = await find(book);
    expect(after).toMatchObject({ sync_enabled: false, on_device: true, send_targets: [{ id: a.id, pending: false, queued_at: null, received_at: expect.any(Number) }] });
    expect(await a.sync()).toEqual([]);
  });

  it('« Toutes » : chacune le reçoit une fois, la marque tombe avec la dernière liseuse reconnue', async () => {
    const [a, b, c] = [await pair(1), await pair(2), byPassword()];
    const book = await add();
    await send(book);
    const late = await pair(3);
    expect(await late.books()).toEqual([]);
    expect(await c.nativeSync()).toEqual([book]);
    expect(await c.nativeSync()).toEqual([]);
    expect(await a.sync()).toEqual([book]);
    expect(await find(book)).toMatchObject({
      sync_enabled: true,
      on_device: true,
      send_targets: [{ id: a.id, pending: false }, { id: b.id, pending: true, received_at: null }],
    });
    expect(await filtered('pending')).toEqual([book]);
    expect(await filtered('present')).toEqual([book]);
    expect(await b.nativeSync()).toEqual([book]);
    expect((await find(book)).sync_enabled).toBe(false);
    expect([await a.sync(), await b.nativeSync(), await c.nativeSync()]).toEqual([[], [], []]);
  });

  it('une liseuse au mot de passe, servie après les autres, reçoit quand même ce qui est allé à toutes, un temps', async () => {
    const [a, c] = [await pair(1), byPassword()];
    const [book, old] = [await add(), await add()];
    await send(book);
    await send(old);
    await a.sync();
    context.db.prepare('UPDATE library_entries SET open_since = open_since - ? WHERE id = ?').run((OPEN_DAYS * 86_400 + 2) * 1000, old);
    expect(await c.sync()).toEqual([book]);
    expect(await c.sync()).toEqual([]);
    // Un envoi ciblé ne fait pas revivre celui qui a expiré.
    await send(old, a);
    expect(await c.books()).toEqual([]);
    expect(await a.books()).toEqual([old]);
  });

  it('synchronisation de KOReader : ancien envoyé après un récent, renvoi, échec, rien de sauté', async () => {
    const [a, b] = [await pair(1), await pair(2)];
    const [old, middle, recent] = [await add(), await add(), await add()];
    await send(recent);
    expect(await a.nativeSync()).toEqual([recent]);
    await send(old, a);
    expect(await a.nativeSync()).toEqual([old]);
    // Le dernier pris est renvoyé, avec un autre.
    await send(old, a);
    await send(middle, a);
    expect(await a.nativeSync()).toEqual([middle, old]);
    await send(middle, a);
    expect(await a.nativeSync()).toEqual([middle]);
    expect(await a.nativeSync()).toEqual([]);
    expect(await b.nativeSync()).toEqual([recent]);
    // Pris dans la liste, mais pas arrivé : KOReader le garde en attente. Un livre plus ancien envoyé ensuite passe devant.
    await send(recent, b);
    b.lastDownload = (await b.catalog())[0]!.mark;
    await send(old, b);
    expect(await b.nativeSync()).toEqual([old]);
  });

  it('le repère d’envoi n’est donné qu’à KOReader, et l’adresse du livre ne change pas', async () => {
    const a = await pair(1);
    const book = await add();
    await send(book);
    const [entry] = await a.catalog();
    expect(entry).toEqual({ mark: expect.stringMatching(new RegExp(`^/opds/send/${book}-\\d{13}$`)), href: `/opds/download/${book}.epub`, book });
    const other = await fetch(`${context.baseUrl}/opds/recent`, { headers: { ...a.headers, 'user-agent': 'Autre' } }).then((r) => r.text());
    expect(other).not.toContain('/opds/send/');
  });

  it('annuler une cible, puis toutes ; le reçu reste connu', async () => {
    const [a, b, c] = [await pair(1), await pair(2), byPassword()];
    const book = await add();
    await send(book);
    expect((await sync(book, false, [a])).body).toMatchObject({ sync_enabled: true, send_targets: [{ id: b.id, pending: true }] });
    expect(await a.books()).toEqual([]);
    await b.sync();
    await send(book, a, b);
    expect((await sync(book, false, [a])).body).toMatchObject({ sync_enabled: true });
    expect((await sync(book, false, [b])).body).toMatchObject({
      sync_enabled: false, send_targets: [{ id: b.id, pending: false, received_at: expect.any(Number) }],
    });
    await send(book);
    expect((await sync(book, false)).body).toMatchObject({ sync_enabled: false });
    expect([await a.books(), await b.books(), await c.books()]).toEqual([[], [], []]);
  });

  it('accès révoqué, remplacé, mot de passe changé : attentes effacées, marque retirée avec la dernière', async () => {
    const [a, b] = [await pair(1), await pair(2)];
    const [both, one, legacy] = [await add(), await add(), await add()];
    await send(both, a, b);
    await send(one, a);
    context.db.prepare('UPDATE library_entries SET sync_enabled = 1 WHERE id = ?').run(legacy);
    // Même identifiant : la liseuse réassociée repart sans rien.
    const again = await pair(1);
    expect(await again.books()).toEqual([legacy]);
    expect((await find(one)).sync_enabled).toBe(false);
    expect(await find(both)).toMatchObject({ sync_enabled: true, send_targets: [{ id: b.id }] });
    expect((await admin.request('DELETE', `/api/device-tokens/${b.id}`)).status).toBe(204);
    expect(await find(both)).toMatchObject({ sync_enabled: false, send_targets: [] });

    await send(one);
    expect((await admin.request('POST', '/api/auth/password', { json: { current: ADMIN_PASSWORD, next: 'une tout autre phrase' } })).status).toBeLessThan(300);
    expect(await find(one)).toMatchObject({ sync_enabled: false, send_targets: [] });
    expect((await find(legacy)).sync_enabled).toBe(true);
    expect(await new Device(ADMIN_USER, 'une tout autre phrase').books()).toEqual([legacy]);
  });

  it('livre marqué avant la mise à jour, ou sans liseuse reconnue : la première servie le retire', async () => {
    const book = await add();
    await send(book);
    const [a, b, c] = [await pair(1), await pair(2), byPassword()];
    expect([await a.books(), await b.books(), await c.books()]).toEqual([[book], [book], [book]]);
    expect(await b.sync()).toEqual([book]);
    expect(await find(book)).toMatchObject({ sync_enabled: false, send_targets: [{ id: b.id, pending: false }] });
    expect([await a.books(), await c.books()]).toEqual([[], []]);
    // Choisir une liseuse pour un livre ainsi marqué le lui réserve ; « Toutes » en fait un envoi à chacune.
    const [chosen, all] = [await add(), await add()];
    context.db.prepare('UPDATE library_entries SET sync_enabled = 1, open_since = 1 WHERE id IN (?, ?)').run(chosen, all);
    await send(chosen, a);
    await send(all);
    expect([await a.books(), await b.books(), await c.books()]).toEqual([[all, chosen], [all], [all]]);
  });

  it('tome suivant : pour la liseuse reconnue qui a fini le précédent, sinon pour toutes', async () => {
    context.users.updateSettings(context.adminId, { auto_next_volume: true });
    const [a, b, c] = [await pair(1), await pair(2), byPassword()];
    const [one, two, three, four] = [
      await add(admin, { name: 'S', index: 1 }), await add(admin, { name: 'S', index: 2 }),
      await add(admin, { name: 'S', index: 3 }), await add(admin, { name: 'S', index: 4 }),
    ];
    // Déjà sur l'autre liseuse, et déjà attendu par elle : celle qui a fini le précédent le reçoit quand même.
    await b.inventory([two]);
    await send(two, b);
    expect((await a.progress(one, 1)).status).toBe(200);
    expect(await a.sync()).toEqual([two]);
    expect(await b.books()).toEqual([two]);
    expect(await c.books()).toEqual([]);
    await admin.request('PATCH', `/api/books/${two}/status`, { json: { status: 'read' } });
    expect([await a.books(), await b.books(), await c.books()]).toEqual([[three], [three, two], [three]]);
    await a.sync();
    // Tome déjà sur cette liseuse : rien.
    await a.inventory([four]);
    await a.progress(three, 1);
    expect(await a.books()).toEqual([]);
  });

  it('« Sur la liseuse » suit chaque liseuse : l’inventaire d’une autre n’efface pas une réception', async () => {
    const [a, b] = [await pair(1), await pair(2)];
    const book = await add();
    await send(book, a);
    await a.sync();
    context.db.prepare("UPDATE library_entries SET sent_at = datetime('now', '-1 hour')").run();
    context.db.prepare('UPDATE book_send_targets SET received_at = received_at - 60').run();
    await b.inventory([]);
    expect(await filtered('present')).toEqual([book]);
    expect((await find(book)).on_device).toBe(true);
    await a.inventory([]);
    expect(await filtered('absent')).toEqual([book]);
    await send(book, b);
    expect([await filtered('pending'), await filtered('absent')]).toEqual([[book], [book]]);
  });

  it('cloisonnement : ni la liseuse, ni l’envoi d’un autre compte ne se voient ou ne se changent', async () => {
    const [a, theirs] = [await pair(1), await pair(1, member, MEMBER_USER)];
    const book = await add();
    expect((await admin.request('PATCH', `/api/books/${book}/share`, { json: { shared: true } })).status).toBe(200);
    const shared = (await list('', member)).items[0]!.id;
    expect((await sync(book, true, [theirs])).status).toBe(404);
    expect((await sync(book, true, [a, theirs])).status).toBe(404);
    expect(await find(book)).toMatchObject({ sync_enabled: false, send_targets: [] });
    expect((await sync(book, true, [theirs], member)).status).toBe(404);
    await send(book, a);
    expect((await sync(shared, true, [theirs], member)).status).toBe(200);
    expect((await sync(book, false, undefined, member)).status).toBe(404);
    expect([await a.books(), await theirs.books()]).toEqual([[book], [shared]]);
    await theirs.sync();
    expect((await find(book)).send_targets).toEqual([{ id: a.id, pending: true, queued_at: expect.any(Number), received_at: null }]);
    expect((await list('', member)).send_devices).toEqual([{ id: theirs.id, name: 'L1', model: 'M' }]);
    expect((await list()).send_devices.map(({ id }) => id)).toEqual([a.id]);
    // Retirer l'accès de l'un ne touche pas à l'autre.
    await member.request('DELETE', `/api/device-tokens/${theirs.id}`);
    expect(await a.books()).toEqual([book]);
  });

  it('retient le dernier choix, sans les liseuses disparues ; refuse une demande mal formée', async () => {
    const [a, b] = [await pair(1), await pair(2)];
    const book = await add();
    expect((await list()).send_choice).toBeNull();
    await send(book, a, b);
    expect((await list()).send_choice).toEqual([a.id, b.id]);
    await admin.request('PATCH', `/api/books/${book}/sync`, { json: { enabled: true, devices: [b.id], undo: true } });
    expect((await list()).send_choice).toEqual([a.id, b.id]);
    await admin.request('DELETE', `/api/device-tokens/${a.id}`);
    expect((await admin.request('GET', `/api/books/${book}`)).body).toMatchObject({ send_choice: [b.id], send_devices: [{ id: b.id }] });
    await admin.request('DELETE', `/api/device-tokens/${b.id}`);
    expect((await list()).send_choice).toBeNull();
    for (const devices of [[], [0], ['1'], Array.from({ length: 21 }, (_, n) => n + 1)]) {
      expect((await admin.request('PATCH', `/api/books/${book}/sync`, { json: { enabled: true, devices } })).status).toBe(400);
    }
  });

  it('migration 024 : une marque existante reste, pour la première liseuse servie', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'elzevir-envoi-'));
    try {
      for (const name of readdirSync(MIGRATIONS_DIR)) if (name < '024') copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(dir, name));
      const file = path.join(dir, 'base.db');
      const before = openDatabase(file, dir);
      before.exec(`INSERT INTO users (id, username, password_hash, sync_key_md5) VALUES (1, 'a', 'x', 'y');
        INSERT INTO books (id, title, sort_title, file_path, file_hash_md5, file_size) VALUES (1, 'A', 'A', 'a', 'a', 1), (2, 'B', 'B', 'b', 'b', 1);
        INSERT INTO library_entries (user_id, book_id, sync_enabled, held_at) VALUES (1, 1, 1, 'x'), (1, 2, 0, 'x');
        INSERT INTO device_tokens (user_id, device_id, name, model, token_sha256, sync_key_sha256, created_at) VALUES (1, 'd', 'n', 'm', 's', 'k', 1);`);
      before.close();
      const after = openDatabase(file);
      expect(after.prepare('SELECT book_id, sync_enabled, open_since IS NOT NULL AS open FROM library_entries').all()).toEqual([
        { book_id: 1, sync_enabled: 1, open: 1 },
        { book_id: 2, sync_enabled: 0, open: 0 },
      ]);
      expect(after.prepare('SELECT * FROM book_send_targets').all()).toEqual([]);
      after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
