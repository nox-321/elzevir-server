import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { escapeMarkdown, markdownLines } from '../src/lib/markdown.js';
import { AnnotationsRepo } from '../src/repos/annotations.js';
import { ProgressRepo } from '../src/repos/progress.js';
import { StatisticsRepo, type Statistics } from '../src/repos/statistics.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

const ONE = '1'.repeat(32);
const TWO = '2'.repeat(32);
const STATE = 'a'.repeat(32);
const OTHER_STATE = 'b'.repeat(32);

interface List {
  total: number;
  items: Array<{ book_id: number; text: string | null; note: string | null; chapter: string | null }>;
  books: Array<{ id: number; title: string }>;
}

describe('Citations et statistiques des liseuses', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let bookId: number;
  let hash: string;

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    bookId = await add('Été à Fictive');
    hash = fingerprints(bookId)[0]!;
  });
  afterEach(() => context.close());

  async function add(title: string): Promise<number> {
    return ((await admin.upload(await buildEpub({ title, chapterText: title }), 'l.epub')).body as { id: number }).id;
  }
  function fingerprints(id: number): string[] {
    return context.db
      .prepare<[number], { partial_md5: string }>(
        'SELECT h.partial_md5 FROM document_hashes h JOIN library_entries e ON e.book_id = h.book_id WHERE e.id = ? ORDER BY h.rowid',
      )
      .all(id)
      .map((row) => row.partial_md5);
  }
  async function put(path: string, body: unknown, { user = ADMIN_USER, https = true } = {}) {
    const password = user === ADMIN_USER ? ADMIN_PASSWORD : MEMBER_PASSWORD;
    const response = await fetch(`${context.baseUrl}/device/${path}`, {
      method: 'PUT',
      headers: {
        authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
        'content-type': 'application/json',
        ...(https ? { 'x-forwarded-proto': 'https' } : {}),
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }
  const inventory = (books: string[], device = ONE, user = ADMIN_USER) =>
    put('inventory', { format: 1, device: 'L', device_id: device, name: 'L', model: 'L', books }, { user });
  const quote = (text: string | null, extra: object = {}) => ({ text, note: null, chapter: null, page: '1', created_at: '2026-03-01 21:00:00', ...extra });
  const annotate = (annotations: object[], { book = hash, device = ONE, state = STATE, user = ADMIN_USER } = {}) =>
    put('annotations', { format: 1, device_id: device, books: [{ book, state, annotations }] }, { user });
  const read = (days: Array<[string, number, number]>, { book = hash, device = ONE, state = STATE, user = ADMIN_USER } = {}) =>
    put('statistics', { format: 1, device_id: device, books: [{ book, state, days }] }, { user });
  const list = async (client = admin, query = '') => (await client.request('GET', `/api/annotations${query}`)).body as List;
  const texts = async (client = admin, query = '') => (await list(client, query)).items.map((item) => item.text ?? item.note);
  const stats = async (client = admin, year?: number) =>
    (await client.request('GET', `/api/statistics${year ? `?year=${year}` : ''}`)).body as Statistics;

  describe('citations', () => {
    it('remplace l’envoi précédent, dans l’ordre du livre, et le rappelle à l’inventaire', async () => {
      expect((await annotate([quote('Premier'), quote(null, { note: 'Sur la page' }), quote('  ', { note: '' })])).body).toEqual({ received: 1, ignored: [] });
      expect(await texts()).toEqual(['Premier', 'Sur la page']);
      expect((await inventory([hash])).body).toMatchObject({ annotations: { [hash]: STATE }, statistics: {} });
      expect((await inventory([hash], TWO)).body).toMatchObject({ annotations: {} });
      await annotate([quote('Second')], { state: OTHER_STATE });
      expect(await texts()).toEqual(['Second']);
      await annotate([]);
      expect(await texts()).toEqual([]);
    });

    it('deux liseuses ne s’effacent pas, et une citation commune n’est donnée qu’une fois', async () => {
      await annotate([quote('Commune'), quote('Une')]);
      await annotate([quote('Commune'), quote('Deux')], { device: TWO });
      expect((await texts()).sort()).toEqual(['Commune', 'Deux', 'Une']);
      await annotate([], { device: TWO });
      expect(await texts()).toEqual(['Commune', 'Une']);
    });

    it('garde les citations d’un livre retiré de la liseuse, même s’il revient sans elles', async () => {
      await annotate([quote('Gardée'), quote('Revenue')]);
      await inventory([]);
      expect((await inventory([hash])).body).toMatchObject({ annotations: {} });
      expect(await texts()).toEqual(['Gardée', 'Revenue']);
      await annotate([]);
      expect(await texts()).toEqual(['Gardée', 'Revenue']);
      // Revenue sur la liseuse : elle la suit de nouveau.
      await annotate([quote('Revenue', { note: 'relue' })]);
      expect((await texts()).sort()).toEqual(['Gardée', 'Revenue']);
      await annotate([]);
      expect(await texts()).toEqual(['Gardée']);
    });

    it('suit un livre corrigé, sous son ancienne ou sa nouvelle empreinte', async () => {
      await annotate([quote('Un'), quote('Deux')]);
      expect((await admin.request('PATCH', `/api/books/${bookId}`, { json: { title: 'Corrigé' } })).status).toBe(200);
      const [, corrected] = fingerprints(bookId);
      expect(corrected).not.toBe(hash);
      await inventory([corrected!]);
      expect((await list()).books).toEqual([{ id: bookId, title: 'Corrigé', authors: expect.anything() }]);
      await annotate([quote('Deux')], { book: corrected! });
      expect(await texts()).toEqual(['Deux']);
    });

    it('laisse de côté un livre inconnu, supprimé ou douteux', async () => {
      expect((await annotate([quote('x')], { book: 'f'.repeat(32) })).body).toEqual({ received: 0, ignored: ['f'.repeat(32)] });
      await annotate([quote('Cachée')]);
      await admin.request('DELETE', `/api/books/${bookId}`);
      expect(await texts()).toEqual([]);
      expect((await annotate([quote('y')])).body).toMatchObject({ received: 0 });
      await admin.request('POST', `/api/books/${bookId}/restore`);
      expect(await texts()).toEqual(['Cachée']);
      const twin = await add('Jumeau');
      context.db.prepare('UPDATE document_hashes SET partial_md5 = ? WHERE book_id = (SELECT book_id FROM library_entries WHERE id = ?)').run(hash, twin);
      expect((await annotate([quote('z')])).body).toMatchObject({ received: 0 });
    });

    it('reste privé, même pour un livre partagé', async () => {
      await admin.request('PATCH', `/api/books/${bookId}/share`, { json: { shared: true } });
      const own = ((await member.request('GET', '/api/books')).body as { items: Array<{ id: number }> }).items[0]!.id;
      await annotate([quote('À l’admin')]);
      await read([['2026-03-01', 60, 1]]);
      expect(await texts(member)).toEqual([]);
      expect((await stats(member)).total_seconds).toBe(0);
      expect((await inventory([hash], ONE, MEMBER_USER)).body).toMatchObject({ annotations: {}, statistics: {} });
      // Même identifiant de liseuse, autre compte : rien ne se mélange.
      await annotate([quote('À la membre')], { user: MEMBER_USER });
      await inventory([], ONE, MEMBER_USER);
      expect(await texts()).toEqual(['À l’admin']);
      expect(await list(member)).toMatchObject({ total: 1, items: [{ book_id: own, text: 'À la membre' }] });
      expect((await member.request('GET', `/api/annotations?book=${bookId}`)).status).toBe(404);
      expect((await member.request('GET', `/api/annotations/export?book=${bookId}`)).status).toBe(404);
      expect((await member.request('GET', '/api/annotations/export')).body).not.toContain('admin');
      expect((await fetch(`${context.baseUrl}/api/annotations`)).status).toBe(401);
      expect((await fetch(`${context.baseUrl}/api/statistics`)).status).toBe(401);
      // Partage retiré : les citations du membre l'attendent.
      await admin.request('PATCH', `/api/books/${bookId}/share`, { json: { shared: false } });
      expect(await texts(member)).toEqual([]);
      await admin.request('PATCH', `/api/books/${bookId}/share`, { json: { shared: true } });
      expect(await texts(member)).toEqual(['À la membre']);
    });

    it('cherche sans accents ni casse, par livre, page par page', async () => {
      const other = await add('Autre');
      await annotate([quote('La forêt s’éveille', { chapter: 'Nuit' }), quote('Rien')]);
      await annotate([quote('Dernière', { created_at: '2026-05-01 08:00:00' })], { book: fingerprints(other)[0]! });
      expect(await texts()).toEqual(['Dernière', 'La forêt s’éveille', 'Rien']);
      expect(await texts(admin, `?q=${encodeURIComponent("FORET s'eveille")}`)).toEqual(['La forêt s’éveille']);
      expect(await texts(admin, '?q=nuit')).toEqual(['La forêt s’éveille']);
      expect(await texts(admin, '?q=ete')).toHaveLength(2);
      expect(await list(admin, `?book=${other}`)).toMatchObject({ total: 1, book: { id: other, title: 'Autre' } });
      expect(await list(admin, '?limit=1&offset=1')).toMatchObject({ total: 3, items: [{ text: 'La forêt s’éveille' }], books: [{ id: bookId }] });
      expect((await admin.request('GET', '/api/annotations?limit=1000')).status).toBe(400);
    });

    it('exporte un Markdown où rien de reçu n’est mis en forme', async () => {
      await annotate([
        quote('# Faux titre\n<script>alert(1)</script>\n- [lien](javascript:x) ![i](http://x.test/a.png)', {
          chapter: '`Chapitre`\n## intrus',
          note: '1. Note *à moi*\n---',
        }),
      ]);
      const response = await admin.request('GET', `/api/annotations/export?book=${bookId}`);
      expect(response.headers.get('content-type')).toContain('text/markdown');
      expect(response.headers.get('content-disposition')).toBe('attachment; filename="citations-ete-a-fictive.md"');
      const body = response.body as string;
      expect(body).toContain('# Citations\n\n## Été à Fictive\n');
      expect(body).toContain('### \\`Chapitre\\` \\#\\# intrus\n');
      expect(body).toContain('> \\# Faux titre\n>\n> \\<script\\>alert(1)\\</script\\>\n>\n> \\- \\[lien\\](javascript:x) !\\[i\\](http\\://x.test/a.png)\n');
      expect(body).toContain('Note : 1\\. Note \\*à moi\\*\n\n\\---\n');
      expect(body).toContain('— p. 1, 2026-03-01');
      expect(markdownLines('a\u2028> b\r\n\n c')).toEqual(['a', '\\> b', 'c']);
      expect(escapeMarkdown('a\u202eb\u0000')).toBe('ab');
    });

    it('limite le nombre de citations d’un compte, sans rien enregistrer au-delà', () => {
      const repo = new AnnotationsRepo(context.db, 1);
      const item = { text: 'x', note: null, chapter: null, page: null, created_at: null, pos0: null, pos1: null, color: null, drawer: null, id: null };
      repo.replace(context.adminId, ONE, [{ book: hash, state: STATE, annotations: [item] }], 1);
      expect(() => repo.replace(context.adminId, TWO, [{ book: hash, state: STATE, annotations: [item] }], 1)).toThrow();
      expect(repo.states(context.adminId, TWO)).toEqual({});
    });
  });

  describe('statistiques', () => {
    it('ne compte jamais deux fois un jour renvoyé, et garde ceux qui ne le sont plus', async () => {
      await read([['2025-12-31', 600, 10], ['2026-03-01', 60, 1]]);
      await read([['2026-03-01', 90, 2]], { state: OTHER_STATE });
      expect(await stats()).toMatchObject({
        years: [2026, 2025], year: 2026, total_seconds: 690,
        days: [{ day: '2026-03-01', seconds: 90, pages: 2 }],
        books: [{ id: bookId, title: 'Été à Fictive', seconds: 90, pages: 2 }],
      });
      expect((await stats(admin, 2025)).days).toEqual([{ day: '2025-12-31', seconds: 600, pages: 10 }]);
      expect((await inventory([hash])).body).toMatchObject({ statistics: { [hash]: OTHER_STATE } });
    });

    it('oublie un jour disparu au milieu de la période envoyée (fuseau changé)', async () => {
      await read([['2026-03-01', 60, 1], ['2026-03-02', 60, 1], ['2026-03-04', 60, 1]]);
      await read([['2026-03-01', 60, 1], ['2026-03-03', 60, 1], ['2026-03-04', 60, 1]], { state: OTHER_STATE });
      expect((await stats()).days.map(({ day }) => day)).toEqual(['2026-03-01', '2026-03-03', '2026-03-04']);
    });

    it('réunit les versions d’un livre ; entre deux liseuses, garde la plus longue lecture du jour', async () => {
      await admin.request('PATCH', `/api/books/${bookId}`, { json: { title: 'Corrigé' } });
      const [, corrected] = fingerprints(bookId);
      await read([['2026-03-01', 60, 1]]);
      await read([['2026-03-01', 30, 1]], { book: corrected! });
      await read([['2026-03-01', 60, 1], ['2026-03-02', 10, 1]], { device: TWO });
      expect((await stats()).books).toEqual([{ id: bookId, title: 'Corrigé', seconds: 100, pages: 3 }]);
    });

    it('réunit les livres absents de la bibliothèque, puis les reconnaît', async () => {
      await read([['2026-03-01', 60, 1]], { book: 'e'.repeat(32) });
      await read([['2026-03-01', 60, 1]], { book: 'f'.repeat(32) });
      expect(await stats()).toMatchObject({ total_seconds: 120, books: [{ id: null, title: null, seconds: 120 }] });
      context.db.prepare('UPDATE document_hashes SET partial_md5 = ?').run('e'.repeat(32));
      expect((await stats()).books.map(({ id }) => id).sort()).toEqual([bookId, null].sort());
    });

    it('écarte les jours d’une horloge déréglée sans refuser l’envoi', async () => {
      expect((await read([['1970-01-01', 60, 1], ['2999-01-01', 60, 1], ['2026-03-01', 60, 1]])).status).toBe(200);
      expect((await stats()).years).toEqual([2026]);
    });

    it('date la fin d’un livre d’après la liseuse, ou à défaut d’après le serveur', async () => {
      const progress = new ProgressRepo(context.db);
      const finish = (at: number) => context.db.prepare('UPDATE library_entries SET finished_at = ? WHERE id = ?').run(at, bookId);
      const epoch = (text: string) => Date.parse(text) / 1000;
      await admin.request('PATCH', `/api/books/${bookId}/status`, { json: { status: 'read' } });
      expect((await stats()).finished).toMatchObject([{ id: bookId }]);
      // Terminé le 31 au soir sur la liseuse, déjà le 1er pour le serveur ; relu depuis.
      finish(epoch('2026-01-01T03:00:00Z'));
      await read([['2025-12-30', 60, 1], ['2025-12-31', 60, 1], ['2026-06-01', 60, 1]]);
      expect((await stats(admin, 2025)).finished).toEqual([{ id: bookId, title: 'Été à Fictive', day: '2025-12-31' }]);
      expect((await stats(admin, 2026)).finished).toEqual([]);
      // Terminé avant que le serveur le note.
      context.db.prepare('UPDATE library_entries SET finished_at = NULL').run();
      expect((await stats()).finished).toMatchObject([{ day: '2026-06-01' }]);
      await admin.request('PATCH', `/api/books/${bookId}/status`, { json: { status: 'reading' } });
      expect((await stats()).finished).toEqual([]);
      // Repris par alignement : la date est celle de la lecture, pas celle du jour.
      const other = await add('Repris');
      progress.record(context.adminId, { document: 'x', progress: '1', percentage: 1, device: 'L', device_id: '1', updated_at: epoch('2024-05-05T12:00:00Z') });
      context.db.prepare('UPDATE kosync_progress SET document = ?').run(fingerprints(other)[0]);
      progress.alignStatuses(context.adminId, [other]);
      expect((await stats(admin, 2024)).finished).toEqual([{ id: other, title: 'Repris', day: '2024-05-05' }]);
      await admin.request('PATCH', `/api/books/${other}/status`, { json: { status: 'archived' } });
      expect((await stats(admin, 2024)).finished).toHaveLength(1);
    });

    it('limite le nombre de jours d’un compte', () => {
      const repo = new StatisticsRepo(context.db, new ProgressRepo(context.db), { days: 1, books: 5 });
      const day = (value: string) => ({ day: value, seconds: 1, pages: 1 });
      expect(() => repo.record(context.adminId, ONE, [{ book: hash, state: STATE, days: [day('2026-01-01'), day('2026-01-02')] }])).toThrow();
      expect(repo.states(context.adminId, ONE)).toEqual({});
    });
  });

  it('refuse un envoi mal formé, sans HTTPS ou sans mot de passe', async () => {
    for (const annotation of [quote('x', { created_at: '2026-02-30 10:00:00' }), quote('x', { created_at: 'hier' }), quote('x'.repeat(20_001)), quote('x', { titre: 'x' })]) {
      expect((await annotate([annotation])).status).toBe(400);
    }
    expect((await annotate([], { book: '../x' })).status).toBe(400);
    expect((await annotate([], { device: 'x' })).status).toBe(400);
    for (const day of [['2026-02-30', 1, 1], ['2026-03-01', -1, 1], ['2026-03-01', 86_401, 1], ['2026-03-01', 1.5, 1], ['2026-03-01', 1]]) {
      expect((await read([day as [string, number, number]])).status).toBe(400);
    }
    expect((await put('statistics', '{')).status).toBe(400);
    expect((await put('annotations', { format: 2, device_id: ONE, books: [] })).status).toBe(400);
    expect((await put('annotations', { format: 1, device_id: ONE, books: [] }, { https: false })).status).toBe(403);
    expect((await put('statistics', { x: 'x'.repeat(4 * 1024 * 1024) })).status).toBe(413);
    const anonymous = await fetch(`${context.baseUrl}/device/annotations`, { method: 'PUT', headers: { 'x-forwarded-proto': 'https' } });
    expect(anonymous.status).toBe(401);
    expect(await texts()).toEqual([]);
  });

  it('efface tout avec le compte', async () => {
    await admin.request('PATCH', `/api/books/${bookId}/share`, { json: { shared: true } });
    await annotate([quote('x')], { user: MEMBER_USER });
    await read([['2026-03-01', 60, 1]], { user: MEMBER_USER });
    expect((await admin.request('DELETE', `/api/users/${context.memberId}`)).status).toBe(204);
    for (const table of ['annotations', 'annotation_sources', 'reading_days', 'reading_sources']) {
      expect(context.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
  });
});
