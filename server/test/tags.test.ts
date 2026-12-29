import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZipFile } from 'yazl';
import { inspectCbz } from '../src/cbz/archive.js';
import { undoInterruptedWrites } from '../src/cbz/edit.js';
import { writeComicInfo, comicDetails } from '../src/cbz/comic-info.js';
import { openDatabase } from '../src/db.js';
import { md5File } from '../src/epub/hash.js';
import { ingestBook } from '../src/epub/ingest.js';
import { parseOpf, rewriteOpf } from '../src/epub/opf.js';
import { backfillTags } from '../src/epub/read-tags.js';
import { settleInterruptedEpubWrites } from '../src/epub/replace.js';
import { ZipArchive, readEpubPackage } from '../src/epub/unzip.js';
import { BulkEditor } from '../src/library/bulk-edit.js';
import { cleanTags } from '../src/library/tags.js';
import { BooksRepo, type BookRecord } from '../src/repos/books.js';
import { BulkEditsRepo, type BulkEditOverview } from '../src/repos/bulk-edits.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, stageUpload, type TestContext } from './helpers/context.js';
import { FakeDevice } from './helpers/device.js';
import { PNG_1X1, buildEpub, buildOpf } from './helpers/epub-fixture.js';

const SUBJECT = 'Science-fiction & fantasy';

function zip(entries: Record<string, Buffer | string>): Promise<Buffer> {
  const archive = new ZipFile();
  for (const [name, content] of Object.entries(entries)) archive.addBuffer(Buffer.from(content), name);
  archive.end();
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
}
const comicInfo = (body: string) => `<?xml version="1.0"?>\n<ComicInfo>\n  ${body}\n</ComicInfo>\n`;
const comic = (body: string, seed = '') => zip({ '1.png': PNG_1X1, 'ComicInfo.xml': comicInfo(body), ...(seed ? { 'note.txt': seed } : {}) });

describe('Étiquettes dans les fichiers', () => {
  it('sont propres, et uniques à la casse et aux accents près', () => {
    expect(cleanTags([' Essai ', 'essai', 'Poésie\n  lyrique', 'POESIE LYRIQUE', '', 'x'.repeat(101), 'C', 'C++'])).toEqual(['Essai', 'Poésie lyrique', 'C', 'C++']);
  });

  it('dc:subject : seuls changent les sujets ajoutés, retirés ou réécrits', () => {
    const long = 'x'.repeat(150);
    const opf = buildOpf({ version: '3.0' }).replace(
      '<dc:subject>Science-fiction &amp; fantasy</dc:subject>',
      `<dc:subject id="s1">Science-fiction &amp; fantasy</dc:subject>
    <meta refines="#s1" property="term">FIC028000</meta>
    <dc:subject id="s2" opf:authority="BISAC">Roman, épique</dc:subject>
    <meta refines="#s2" property="term">FIC002000</meta>
    <dc:subject>${long}</dc:subject>`,
    );
    expect(cleanTags(parseOpf(opf).subjects ?? [])).toEqual([SUBJECT, 'Roman, épique']);
    const same = rewriteOpf(opf, {});
    expect(rewriteOpf(opf, { tags: [SUBJECT, 'Roman, épique'] })).toBe(same);
    const changed = rewriteOpf(opf, { tags: ['roman, epique', 'Désert <rouge>'] });
    expect(changed).toBe(
      same
        .replace('\n    <dc:subject id="s1">Science-fiction &amp; fantasy</dc:subject>\n    <meta refines="#s1" property="term">FIC028000</meta>', '')
        .replace('Roman, épique', 'roman, epique')
        .replace(`${long}</dc:subject>`, `${long}</dc:subject>\n    <dc:subject>Désert &lt;rouge&gt;</dc:subject>`),
    );
    expect(parseOpf(rewriteOpf(changed, { tags: [] })).subjects).toEqual([long]);
  });

  it('ComicInfo : un genre reste un genre, une étiquette nouvelle va dans Tags', () => {
    const details = comicDetails({ title: 'Un', sort_title: 'Un', authors: [], series: null, series_index: null, language: null, isbn: null, publisher: null, published_date: null, description: null, tags: [] });
    const source = Buffer.from(comicInfo('<Title>Un</Title>\n  <Genre>Aventure, Humour</Genre>\n  <Web>x</Web>'));
    const write = (tags: string[] | null) => writeComicInfo(source, { ...details, tags })?.toString();
    expect(write(['Aventure', 'Humour'])).toBeUndefined();
    expect(write(null)).toBeUndefined();
    expect(write(['Humour', 'À lire, vite'])).toBe(comicInfo('<Title>Un</Title>\n  <Genre>Humour</Genre>\n  <Tags>À lire vite</Tags>\n  <Web>x</Web>'));
    expect(write([])).toBe(comicInfo('<Title>Un</Title>\n  <Web>x</Web>'));
  });
});

describe('Étiquettes d’une bibliothèque', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let free: number;

  beforeEach(async () => {
    free = Infinity;
    context = await createTestContext({ TRUST_PROXY: '1' }, { bulkEditOptions: { freeBytes: async () => free, waitMs: 5 } });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
  });
  afterEach(() => context.close());

  const add = (content: Buffer, name = 'livre.epub', ownerId = context.adminId) =>
    ingestBook(context.epub, { ownerId, uploadPath: stageUpload(context, content), originalName: name });
  const epub = async (title: string, ownerId = context.adminId) => add(await buildEpub({ title, chapterText: title, withCover: false }), 'livre.epub', ownerId);
  const fileOf = (book: { file_path: string }) => path.join(context.config.booksDir, book.file_path);
  const get = async <T>(url: string, client = admin) => (await client.request('GET', url)).body as T;
  const find = (id: number) => context.books.findById(context.adminId, id)!;

  async function subjectsOf(book: { file_path: string }) {
    const archive = await ZipArchive.open(fileOf(book));
    try {
      return parseOpf((await readEpubPackage(archive)).opfXml).subjects;
    } finally {
      archive.close();
    }
  }

  it('sont lues à l’import, montrées, modifiées dans la fiche et dans le fichier', async () => {
    const book = await epub('Dune');
    expect(await get(`/api/books/${book.id}`)).toMatchObject({ tags: [SUBJECT] });
    const { status, body } = await admin.request('PATCH', `/api/books/${book.id}`, { json: { tags: ['Désert', ' désert ', 'Science-fiction'] } });
    expect([status, (body as { tags: string[] }).tags]).toEqual([200, ['Désert', 'Science-fiction']]);
    expect(await subjectsOf(find(book.id))).toEqual(['Désert', 'Science-fiction']);
    expect(await md5File(fileOf(find(book.id)))).toBe(find(book.id).file_hash_md5);
    await admin.request('PATCH', `/api/books/${book.id}`, { json: { title: 'Dune 2' } });
    expect(find(book.id).tags).toEqual(['Désert', 'Science-fiction']);
    expect((await admin.request('PATCH', `/api/books/${book.id}`, { json: { tags: ['x'.repeat(101)] } })).status).toBe(400);

    const cbz = await add(await comic('<Title>BD</Title><Genre>Aventure</Genre><Tags>Mer; Pirates</Tags>'), 'bd.cbz');
    expect(cbz.tags).toEqual(['Aventure', 'Mer', 'Pirates']);
    await admin.request('PATCH', `/api/books/${cbz.id}`, { json: { tags: ['Aventure', 'Pirates', 'Relié'] } });
    const xml = (await inspectCbz(fileOf(cbz))).comicInfo!.toString();
    expect(xml).toContain('<Genre>Aventure</Genre>');
    expect(xml).toContain('<Tags>Pirates, Relié</Tags>');
  });

  it('un livre entré avant la 1.7.0 est lu après coup, sans changer de fichier', async () => {
    const book = await epub('Ancien');
    const cbz = await add(await comic('<Title>BD</Title><Genre>Aventure</Genre>'), 'bd.cbz');
    await admin.request('PATCH', `/api/books/${cbz.id}`, { json: { title: 'BD corrigée' } });
    const lost = await epub('Perdu');
    unlinkSync(fileOf(lost));
    const damaged = await epub('Abîmé');
    writeFileSync(fileOf(damaged), 'rien');
    // Comme dans une base de la 1.6.0.
    context.db.prepare('UPDATE books SET tags_json = NULL').run();
    context.db.prepare("UPDATE cbz_originals SET details = json_remove(details, '$.tags')").run();
    expect(await get(`/api/books/${book.id}`)).toMatchObject({ tags: [] });
    const hashes = [book, cbz].map(({ id }) => find(id).file_hash_md5);
    const errors: string[] = [];
    expect(await backfillTags({ ...context.epub, logError: (message) => errors.push(message) })).toEqual({ read: 3, failed: 1 });
    expect(errors).toHaveLength(1);
    expect([book, cbz, damaged, lost].map(({ id }) => find(id).tags)).toEqual([[SUBJECT], ['Aventure'], [], null]);
    expect([book, cbz].map(({ id }) => find(id).file_hash_md5)).toEqual(hashes);
    // Le fichier reçu redevient l'original quand la fiche le redevient, comme avant.
    await admin.request('PATCH', `/api/books/${cbz.id}`, { json: { tags: ['Aventure', 'Mer'] } });
    await admin.request('PATCH', `/api/books/${cbz.id}`, { json: { title: 'BD', tags: ['Aventure'] } });
    const xml = (await inspectCbz(fileOf(cbz))).comicInfo!.toString();
    expect(xml).toContain('<ComicInfo>\n  <Title>BD</Title><Genre>Aventure</Genre>\n</ComicInfo>');
  });

  it('corrigé avant d’avoir été relu, un livre garde les étiquettes de son fichier', async () => {
    const book = await epub('Ancien');
    context.db.prepare('UPDATE books SET tags_json = NULL').run();
    await admin.request('PATCH', `/api/books/${book.id}`, { json: { title: 'Nouveau' } });
    expect(find(book.id).tags).toEqual([SUBJECT]);
    expect(await subjectsOf(find(book.id))).toEqual([SUBJECT]);
  });

  it('se comptent, filtrent et se cherchent, sans rien dire des livres d’un autre compte', async () => {
    const [a, b] = [await epub('Alpha'), await epub('Bravo')];
    const other = await epub('Charlie', context.memberId);
    await admin.request('PATCH', `/api/books/${a.id}`, { json: { tags: ['Poésie', 'Mer'] } });
    await admin.request('PATCH', `/api/books/${b.id}`, { json: { tags: ['poesie'] } });
    await member.request('PATCH', `/api/books/${other.id}`, { json: { tags: ['Secret', 'Mer'] } });
    expect(await get('/api/books/tags')).toEqual([{ tag: 'Poésie', count: 2 }, { tag: 'Mer', count: 1 }]);
    const titles = async (query: string) => (await get<{ items: BookRecord[] }>(`/api/books?${query}`)).items.map(({ title }) => title).sort();
    expect(await titles('tag=POESIE')).toEqual(['Alpha', 'Bravo']);
    expect(await titles('tag=mer')).toEqual(['Alpha']);
    expect(await titles('tag=secret')).toEqual([]);
    expect(await titles('q=mer')).toEqual(['Alpha']);
    const device = await FakeDevice.pair(context, admin, ADMIN_USER, 1);
    expect((await device.call('GET', '/device/library?q=mer')).body).toMatchObject({ total: 1, books: [{ title: 'Alpha' }] });
  });

  it('étagère automatique : se remplit seule, et ne se range pas à la main', async () => {
    const [a, b] = [await epub('Alpha'), await epub('Bravo')];
    const other = await epub('Charlie', context.memberId);
    const create = (json: object, client = admin) => client.request('POST', '/api/shelves', { json });
    const { status, body: shelf } = (await create({ name: 'Mer', rule: { tags: ['mer', 'Océan'] } })) as { status: number; body: { id: number } };
    expect([status, shelf]).toEqual([201, { id: expect.any(Number), name: 'Mer', position: 0, book_count: 0, rule: { tags: ['mer', 'Océan'] } }]);
    for (const id of [a.id, b.id]) await admin.request('PATCH', `/api/books/${id}`, { json: { tags: ['OCEAN', 'Mer'], series: 'Cycle', series_index: id === a.id ? 2 : 1 } });
    await member.request('PATCH', `/api/books/${other.id}`, { json: { tags: ['Mer'] } });

    expect(await get('/api/shelves')).toMatchObject([{ book_count: 2 }]);
    const titles = (books: unknown) => (books as Array<{ title: string }>).map(({ title }) => title);
    expect(titles(await get(`/api/shelves/${shelf.id}/books`))).toEqual(['Bravo', 'Alpha']);
    expect(titles((await get<{ items: unknown }>(`/api/books?shelf_id=${shelf.id}`)).items)).toEqual(['Bravo', 'Alpha']);
    expect(await get(`/api/books/${a.id}`)).toMatchObject({ shelves: [{ id: shelf.id, name: 'Mer' }] });
    const device = await FakeDevice.pair(context, admin, ADMIN_USER, 1);
    expect((await device.call('GET', `/device/library?shelf=${shelf.id}`)).body).toMatchObject({ total: 2, books: [{ title: 'Bravo' }, { title: 'Alpha' }] });

    for (const [method, url, json] of [
      ['POST', 'books', { book_id: a.id }],
      ['DELETE', `books/${a.id}`, undefined],
      ['PUT', 'order', { book_ids: [a.id, b.id] }],
    ] as const) {
      expect((await admin.request(method, `/api/shelves/${shelf.id}/${url}`, { json })).status).toBe(409);
      expect((await member.request(method, `/api/shelves/${shelf.id}/${url}`, { json })).status).toBe(404);
    }
    const patch = (json: object) => admin.request('PATCH', `/api/shelves/${shelf.id}`, { json });
    expect((await patch({ rule: { status: 'read' } })).body).toMatchObject({ book_count: 0 });
    await admin.request('PATCH', `/api/books/${b.id}/status`, { json: { status: 'read' } });
    expect(await get('/api/shelves')).toMatchObject([{ book_count: 1 }]);
    // Un livre à la corbeille n'y est plus.
    await admin.request('DELETE', `/api/books/${b.id}`);
    expect(await get('/api/shelves')).toMatchObject([{ book_count: 0 }]);

    const manual = (await create({ name: 'À la main' })).body as { id: number };
    expect((await admin.request('PATCH', `/api/shelves/${manual.id}`, { json: { rule: { status: 'read' } } })).status).toBe(409);
    for (const rule of [{}, { tags: [] }, { rating: 6 }, { language: '??' }, { autre: 1 }]) expect((await create({ name: 'Non', rule })).status).toBe(400);
  });

  it('chaque critère d’une règle compte, et tous ensemble', async () => {
    const book = await epub('Alpha');
    const cbz = await add(await comic('<Title>BD</Title>'), 'bd.cbz');
    await admin.request('PATCH', `/api/books/${book.id}`, { json: { series: 'Élan', authors: [{ name: 'Zoé Noël' }], language: 'fr' } });
    await admin.request('PUT', `/api/books/${book.id}/review`, { json: { rating: 4 } });
    const matches = async (rule: object) => {
      const { id } = (await admin.request('POST', '/api/shelves', { json: { name: JSON.stringify(rule).slice(0, 60), rule } })).body as { id: number };
      return (await get<BookRecord[]>(`/api/shelves/${id}/books`)).map((found) => found.id);
    };
    for (const rule of [{ series: 'elan' }, { author: 'ZOE NOEL' }, { language: 'fra' }, { rating: 4 }, { format: 'epub' }, { rating: 3, status: 'to_read', tags: [SUBJECT] }]) {
      expect(await matches(rule), JSON.stringify(rule)).toEqual([book.id]);
    }
    expect(await matches({ format: 'cbz' })).toEqual([cbz.id]);
    expect(await matches({ rating: 5 })).toEqual([]);
    expect(await matches({ series: 'elan', format: 'cbz' })).toEqual([]);
  });

  describe('Correction de plusieurs livres', () => {
    type Edit = (BulkEditOverview & { waiting: boolean }) | null;
    const overview = async (client = admin) => (await get<{ edit: Edit }>('/api/bulk-edit', client)).edit;
    async function finished(client = admin): Promise<NonNullable<Edit>> {
      for (;;) {
        const edit = await overview(client);
        if (edit?.state !== 'running') return edit!;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
    const start = (ids: number[], changes: object, client = admin) => client.request('POST', '/api/bulk-edit', { json: { ids, changes } });

    it('change auteur, série, langue et étiquettes, dans les fiches et les fichiers', async () => {
      const [a, b] = [await epub('Alpha'), await epub('Bravo')];
      const cbz = await add(await comic('<Title>BD</Title><Genre>Aventure</Genre>'), 'bd.cbz');
      await admin.request('PATCH', `/api/books/${a.id}`, { json: { series: 'Ancienne', series_index: 3 } });
      const changes = { authors: ['Zoé Noël'], series: 'Cycle', language: 'eng', add_tags: ['Mer'], remove_tags: ['aventure', SUBJECT] };
      expect((await start([a.id, b.id, cbz.id, 9_999], changes)).status).toBe(202);
      expect(await finished()).toMatchObject({ state: 'done', total: 3, processed: 3, issues: [], finished_at: expect.any(Number) });
      for (const { id } of [a, b, cbz]) {
        const book = find(id);
        expect(book).toMatchObject({ authors: [{ name: 'Zoé Noël', file_as: 'Noël, Zoé' }], series: 'Cycle', language: 'en', tags: ['Mer'] });
        expect(await md5File(fileOf(book))).toBe(book.file_hash_md5);
      }
      expect(find(a.id).series_index).toBe(3);
      expect(await subjectsOf(find(a.id))).toEqual(['Mer']);
      expect((await inspectCbz(fileOf(cbz))).comicInfo!.toString()).toContain('<Tags>Mer</Tags>');
      expect((await start([a.id], { series: null })).status).toBe(202);
      await finished();
      expect(find(a.id)).toMatchObject({ series: null, series_index: null });
      expect((await admin.request('DELETE', '/api/bulk-edit')).status).toBe(204);
      expect(await overview()).toBeNull();
    });

    it('refuse une demande vide ou mal formée', async () => {
      const { id } = await epub('Alpha');
      for (const [ids, changes] of [[[id], {}], [[], { series: 'X' }], [[id], { add_tags: [] }], [[id], { title: 'X' }], [[id], { language: '??' }], [[id], { authors: [] }]] as const) {
        expect((await start([...ids], changes)).status, JSON.stringify(changes)).toBe(400);
      }
      expect((await new ApiClient(context.baseUrl).request('GET', '/api/bulk-edit')).status).toBe(401);
    });

    it('laisse intact ce qu’il ne peut pas modifier, le dit, et sait réessayer', async () => {
      const mine = await epub('Alpha');
      const lost = await epub('Perdu');
      const damaged = await epub('Abîmé');
      const theirs = await epub('À autrui', context.memberId);
      const hidden = await epub('Caché', context.memberId);
      await member.request('PATCH', `/api/books/${theirs.id}/share`, { json: { shared: true } });
      const shared = (await get<{ items: BookRecord[] }>('/api/books')).items.find(({ title }) => title === 'À autrui')!;
      const kept = readFileSync(fileOf(lost));
      unlinkSync(fileOf(lost));
      writeFileSync(fileOf(damaged), 'rien');
      await start([mine.id, lost.id, damaged.id, shared.id, theirs.id, hidden.id], { add_tags: ['Mer'] });
      const { total, issues } = await finished();
      expect([total, issues.map(({ title, reason }) => [title, reason])]).toEqual([4, [['Perdu', 'missing'], ['Abîmé', 'damaged'], ['À autrui', 'forbidden']]]);
      expect(find(mine.id).tags).toContain('Mer');
      expect(context.books.findById(context.memberId, theirs.id)!.tags).toEqual([SUBJECT]);
      writeFileSync(fileOf(lost), kept);
      expect((await admin.request('POST', '/api/bulk-edit/resume')).status).toBe(202);
      expect((await finished()).issues.map(({ reason }) => reason)).toEqual(['damaged', 'forbidden']);
      expect(find(lost.id).tags).toContain('Mer');
      expect(await overview(member)).toBeNull();
      expect((await member.request('POST', '/api/bulk-edit/resume')).status).toBe(404);
    });

    it('s’arrête, reprend, ne se cumule pas, et s’interrompt si le disque est plein', async () => {
      const books = [await epub('Alpha'), await epub('Bravo'), await epub('Charlie')];
      free = 0;
      await start(books.map(({ id }) => id), { add_tags: ['Mer'] });
      expect(await finished()).toMatchObject({ state: 'space', processed: 0 });
      expect((await start([books[0]!.id], { add_tags: ['Autre'] })).status).toBe(409);
      free = Infinity;
      await admin.request('POST', '/api/bulk-edit/resume');
      const { body } = await admin.request('POST', '/api/bulk-edit/stop');
      const stopped = (body as { edit: BulkEditOverview }).edit;
      expect(['stopped', 'done']).toContain(stopped.state);
      await admin.request('POST', '/api/bulk-edit/resume');
      expect(await finished()).toMatchObject({ state: 'done', processed: 3 });
      for (const { id } of books) expect(find(id).tags).toContain('Mer');
    });

    it('deux comptes avancent à tour de rôle', async () => {
      const mine = [await epub('Alpha'), await epub('Bravo')];
      const theirs = [await epub('Charlie', context.memberId)];
      const order: number[] = [];
      const repo = new BulkEditsRepo(context.db);
      repo.create(context.adminId, mine.map(({ id }) => id), { series: 'X' }, 1);
      repo.create(context.memberId, theirs.map(({ id }) => id), { series: 'Y' }, 1);
      for (let step = repo.next(1); step; step = repo.next(1)) {
        order.push(step.entry_id);
        repo.note(step, 'done');
      }
      expect(order).toEqual([mine[0]!.id, theirs[0]!.id, mine[1]!.id]);
      expect([repo.state(context.adminId), repo.state(context.memberId)]).toEqual(['done', 'done']);
    });
  });
});

describe('Correction de plusieurs livres : processus tué', () => {
  const SCRIPT = path.join(import.meta.dirname, 'helpers/mark-crash.ts');
  const crash = (...args: string[]): Promise<boolean> =>
    new Promise((resolve, reject) => {
      execFile(process.execPath, ['--import', 'tsx', SCRIPT, ...args], (error, _out, stderr) => {
        if (!error) resolve(false);
        else if (error.signal === 'SIGKILL') resolve(true);
        else reject(new Error(stderr));
      });
    });

  it('à chaque étape, chaque livre reste entier, et la correction reprend', { timeout: 300_000 }, async () => {
    const context = await createTestContext();
    const root = mkdtempSync(path.join(os.tmpdir(), 'lot-crash-'));
    try {
      const { adminId, epub } = context;
      const ids: number[] = [];
      for (const [content, name] of [
        [await buildEpub({ title: 'Un', withCover: false }), 'un.epub'],
        [await comic('<Title>Deux</Title>'), 'deux.cbz'],
        [await buildEpub({ title: 'Trois', chapterText: 'trois' }), 'trois.epub'],
      ] as const) ids.push((await ingestBook(epub, { ownerId: adminId, uploadPath: stageUpload(context, content), originalName: name })).id);
      context.db.pragma('wal_checkpoint(TRUNCATE)');
      const start = path.join(root, 'départ');
      cpSync(context.config.dataDir, start, { recursive: true });
      const request = JSON.stringify({ ids, changes: { series: 'Cycle', add_tags: ['Mer'] } });

      /** Redémarrage, puis reprise. */
      async function check(dataDir: string): Promise<number> {
        for (const name of readdirSync(path.join(dataDir, 'tmp'))) rmSync(path.join(dataDir, 'tmp', name));
        const db = openDatabase(path.join(dataDir, 'elzevir.db'));
        try {
          const books = new BooksRepo(db);
          const ctx = { tmpDir: path.join(dataDir, 'tmp'), booksDir: path.join(dataDir, 'books'), coversDir: path.join(dataDir, 'covers'), books };
          expect((await settleInterruptedEpubWrites(ctx)).failed).toBe(0);
          expect((await undoInterruptedWrites(books, ctx.booksDir)).failed).toBe(0);
          const consistent = async () => {
            let corrected = 0;
            for (const id of ids) {
              const book = books.findById(adminId, id)!;
              expect(await md5File(path.join(ctx.booksDir, book.file_path))).toBe(book.file_hash_md5);
              expect(book.series === 'Cycle').toBe(book.tags!.includes('Mer'));
              if (book.series === 'Cycle') corrected += 1;
            }
            return corrected;
          };
          const before = await consistent();
          const editor = new BulkEditor({ epub: ctx, repo: new BulkEditsRepo(db), isBackupRunning: () => false, freeBytes: async () => Infinity });
          const state = editor.overview(adminId)?.state;
          if (state === undefined) return before;
          expect(['interrupted', 'done']).toContain(state);
          editor.resume(adminId);
          while (editor.overview(adminId)?.state === 'running') await new Promise((resolve) => setTimeout(resolve, 2));
          expect(editor.overview(adminId)).toMatchObject({ state: 'done', processed: 3, issues: [] });
          expect(await consistent()).toBe(3);
          await editor.shutdown();
          return before;
        } finally {
          db.close();
        }
      }

      const seen = new Set<number>();
      for (let step = 1, killed = true; killed; ) {
        const batch = Array.from({ length: 4 }, (_, i) => step + i);
        const results = await Promise.all(
          batch.map(async (at) => {
            const dataDir = path.join(root, String(at));
            cpSync(start, dataDir, { recursive: true });
            const result = await crash(dataDir, String(at), 'lot', String(adminId), request);
            seen.add(await check(dataDir));
            rmSync(dataDir, { recursive: true });
            return result;
          }),
        );
        killed = results.every(Boolean);
        step += batch.length;
      }
      expect([...seen].sort()).toEqual([0, 1, 2, 3]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      await context.close();
    }
  });
});
