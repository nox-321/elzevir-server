import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BookFormat } from '../src/formats.js';
import { InventoriesRepo } from '../src/repos/inventories.js';
import { ProgressRepo } from '../src/repos/progress.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, createTestContext, type TestContext } from './helpers/context.js';

describe('Tome suivant automatique', () => {
  let context: TestContext;
  let progress: ProgressRepo;
  let admin: number;
  let count: number;

  beforeEach(async () => {
    context = await createTestContext();
    progress = new ProgressRepo(context.db);
    admin = context.adminId;
    count = 0;
    context.users.updateSettings(admin, { auto_next_volume: true });
  });
  afterEach(() => context.close());

  const md5 = (n: number) => n.toString(16).padStart(32, '0');
  function add(index: number | null, { series = 'Série' as string | null, format = 'epub' as BookFormat, owner = admin } = {}): number {
    count += 1;
    return context.books.createWithHash(owner, {
      title: `Livre ${count}`, sort_title: `Livre ${count}`, authors: [], series, series_index: index, language: null, isbn: null,
      publisher: null, published_date: null, description: null, format, file_path: `${count}.${format}`, file_hash_md5: md5(count),
      partial_md5: md5(count + 1000), file_size: 1,
    }).id;
  }
  const flagged = (user = admin) =>
    context.books.list(user, { page: 1, perPage: 100, forDevice: null }).items.map(({ id }) => id).sort((a, b) => a - b);
  const finish = (id: number, user = admin) => context.books.setStatus(user, id, 'read');
  /** `n` : numéro d'ajout du livre. */
  const read = (n: number, percentage: number) =>
    progress.record(admin, { document: md5(n + 1000), progress: 'x', percentage, device: 'L', device_id: '1', updated_at: n });

  it('désactivé par défaut, réglé par le compte', async () => {
    const client = new ApiClient(context.baseUrl);
    const login = await client.login(ADMIN_USER, ADMIN_PASSWORD);
    expect(login.body).toMatchObject({ auto_next_volume: true });
    expect((await client.request('PATCH', '/api/auth/me', { json: { auto_next_volume: false } })).status).toBe(200);
    expect((await client.request('PATCH', '/api/auth/me', { json: { language: 'fr' } })).status).toBe(200);
    expect((await client.request('GET', '/api/auth/me')).body).toMatchObject({ auto_next_volume: false });
    expect((await client.request('PATCH', '/api/auth/me', { json: { auto_next_volume: 1 } })).status).toBe(400);
    expect(context.users.findById(context.memberId)?.auto_next_volume).toBe(0);

    const first = add(1);
    const second = add(2);
    finish(first);
    expect(flagged()).toEqual([]);
    // Terminé sans le réglage : le terminer de nouveau, avec, compte.
    context.users.updateSettings(admin, { auto_next_volume: true });
    context.books.setStatus(admin, first, 'reading');
    finish(first);
    expect(flagged()).toEqual([second]);
  });

  it('marque le tome suivant depuis la liseuse, le lecteur web ou à la main', () => {
    const [, two, three, four] = [add(1), add(2), add(3), add(4)] as const;
    read(1, 0.5);
    expect(flagged()).toEqual([]);
    read(1, 0.995);
    expect(flagged()).toEqual([two]);
    progress.recordWeb(admin, two, { percentage: 1, locator: { page: 1, pages: 1 }, updated_at: 1 });
    expect(flagged()).toEqual([two, three]);
    finish(three);
    expect(flagged()).toEqual([two, three, four]);
  });

  it('ne recommence jamais pour le même livre', () => {
    const first = add(1);
    const second = add(2);
    finish(first);
    context.books.setSyncEnabled(admin, second, false);
    read(1, 1);
    finish(first);
    context.books.setStatus(admin, first, 'to_read');
    read(1, 1);
    expect(context.books.findById(admin, first)?.status).toBe('read');
    expect(flagged()).toEqual([]);
  });

  it('prend le numéro juste au-dessus, sans sauter de tome', () => {
    const [half, one, four] = [add(0.5), add(1), add(4)] as const;
    finish(half);
    expect(flagged()).toEqual([one]);
    finish(one);
    expect(flagged()).toEqual([one]);
    const special = add(4.5);
    add(5);
    finish(four);
    expect(flagged()).toEqual([one, special]);
  });

  it('ne traite ni livre sans numéro ni autre série', () => {
    add(2, { series: 'Autre' });
    add(1, { series: null });
    for (const id of [add(1), add(null), add(1, { series: null })]) finish(id);
    expect(flagged()).toEqual([]);
  });

  it.each(['reading', 'read', 'archived'] as const)('laisse un tome « %s »', (status) => {
    const first = add(1);
    context.books.setStatus(admin, add(2), status);
    finish(first);
    expect(flagged()).toEqual([]);
  });

  it('laisse un tome à la corbeille, ou déjà sur une liseuse', () => {
    const first = add(1);
    const second = add(2);
    const third = add(3);
    new InventoriesRepo(context.db).replace(admin, 'Liseuse', null, [md5(count + 1000)], 1);
    finish(second);
    expect(flagged()).toEqual([]);
    context.books.softDelete(admin, second);
    finish(first);
    expect(flagged()).toEqual([]);
    expect(context.books.findById(admin, third)?.sync_enabled).toBe(false);
  });

  it('un même tome en deux formats : un seul, celui du livre terminé ; aucun si l’autre est commencé', () => {
    const first = add(1, { format: 'cbz' });
    const epub = add(2);
    const comic = add(2, { format: 'cbz' });
    const third = add(3);
    finish(first);
    expect(flagged()).toEqual([comic]);
    context.books.setStatus(admin, add(3, { format: 'cbz' }), 'reading');
    finish(epub);
    expect(flagged()).toEqual([comic]);
    expect(context.books.findById(admin, third)?.sync_enabled).toBe(false);
  });

  it('reste propre au compte, livres partagés compris', () => {
    const { memberId } = context;
    const first = add(1, { owner: memberId });
    const second = add(2);
    const hidden = add(2, { owner: memberId });
    context.users.updateSettings(memberId, { auto_next_volume: true });
    context.users.updateSettings(admin, { auto_next_volume: false });
    context.books.setStatus(memberId, hidden, 'archived');
    finish(first, memberId);
    expect([flagged(), flagged(memberId)]).toEqual([[], []]);

    const third = add(3);
    const fourth = add(4);
    for (const id of [second, third, fourth]) context.books.setShare(admin, id, 'all');
    const seen = (index: number) => context.books.list(memberId, { page: 1, perPage: 100 }).items.find((book) => book.series_index === index)!.id;
    finish(seen(3), memberId);
    expect(flagged(memberId)).toEqual([seen(4)]);
    expect(flagged()).toEqual([]);
  });

  it('un livre ajouté alors qu’il était déjà lu ne marque rien', () => {
    const second = add(2);
    read(2, 1);
    const first = add(1);
    progress.alignStatuses(admin, [first]);
    expect(context.books.findById(admin, first)?.status).toBe('read');
    expect(context.books.findById(admin, second)?.sync_enabled).toBe(false);
  });
});
