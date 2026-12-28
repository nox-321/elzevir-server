import { execFile } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZipFile } from 'yazl';
import { inspectCbz } from '../src/cbz/archive.js';
import { undoInterruptedWrites } from '../src/cbz/edit.js';
import { openDatabase } from '../src/db.js';
import * as archives from '../src/epub/archive.js';
import { editBook } from '../src/epub/edit.js';
import { md5File } from '../src/epub/hash.js';
import { ingestBook } from '../src/epub/ingest.js';
import { isMarkedCopy, parseOpf, rewriteOpf } from '../src/epub/opf.js';
import { settleInterruptedEpubWrites } from '../src/epub/replace.js';
import { ZipArchive, readEpubPackage } from '../src/epub/unzip.js';
import { BooksRepo, type BookRecord } from '../src/repos/books.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, stageUpload, type TestContext } from './helpers/context.js';
import { buildEpub, buildOpf, PNG_1X1 } from './helpers/epub-fixture.js';

const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const OTHER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const count = (text: string, part: string) => text.split(part).length - 1;

function zip(entries: Record<string, Buffer | string>, comment?: string): Promise<Buffer> {
  const archive = new ZipFile();
  for (const [name, content] of Object.entries(entries)) archive.addBuffer(Buffer.from(content), name);
  archive.end((comment ? { comment } : {}) as never);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
}

describe('Identifiant Elzevir dans un OPF', () => {
  const opf = buildOpf({ isbn: '978-0-306-40615-7' });

  it('s’ajoute après les autres, sans toucher au reste', () => {
    const marked = rewriteOpf(opf, { elzevirId: UUID });
    expect(marked.replace(`\n    <dc:identifier>urn:elzevir:${UUID}</dc:identifier>`, '')).toBe(rewriteOpf(opf, {}));
    expect(marked.indexOf('urn:elzevir')).toBeGreaterThan(marked.indexOf('978-0-306-40615-7'));
    expect(parseOpf(marked)).toEqual({ ...parseOpf(opf), elzevirId: UUID });
    expect(isMarkedCopy(opf, marked, UUID)).toBe(true);
  });

  it('n’est jamais pris pour un ISBN', () => {
    const bare = buildOpf({ isbn: 'inconnu' });
    // Rien que des chiffres : le cas le plus trompeur.
    for (const uuid of [UUID, '97803064-0615-4978-8030-640615797803']) {
      expect(parseOpf(rewriteOpf(bare, { elzevirId: uuid })).isbn).toBeNull();
      const corrected = rewriteOpf(rewriteOpf(bare, { elzevirId: uuid }), { isbn: '9780306406157', elzevirId: uuid });
      expect(parseOpf(corrected)).toMatchObject({ isbn: '9780306406157', elzevirId: uuid });
    }
  });

  it('remplace un identifiant Elzevir précédent, sauf celui du paquet', () => {
    const twice = rewriteOpf(rewriteOpf(opf, { elzevirId: OTHER }), { elzevirId: UUID });
    expect(twice).toBe(rewriteOpf(opf, { elzevirId: UUID }));
    const own = opf.replace('urn:uuid:12345678-1234-1234-1234-123456789abc', `urn:elzevir:${OTHER}`);
    const marked = rewriteOpf(own, { elzevirId: UUID });
    expect(marked).toContain(`<dc:identifier id="BookId" opf:scheme="UUID">urn:elzevir:${OTHER}</dc:identifier>`);
    expect(count(marked, `urn:elzevir:${UUID}`)).toBe(1);
    expect(isMarkedCopy(own, marked, UUID)).toBe(true);
  });

  it('une copie qui diffère en quoi que ce soit n’est pas reconnue', () => {
    const marked = rewriteOpf(opf, { elzevirId: UUID });
    for (const wrong of [
      opf,
      marked.replace('123456789abc', '123456789abd'),
      marked.replace('Pocket', 'Pocke'),
      marked.replace('unique-identifier="BookId"', 'unique-identifier="Autre"'),
      marked.replace('</dc:identifier>', `</dc:identifier><dc:identifier>urn:elzevir:${UUID}</dc:identifier>`),
      marked.replace(UUID, OTHER),
    ]) {
      expect(isMarkedCopy(opf, wrong, UUID)).toBe(false);
    }
  });
});

describe('Marquer la bibliothèque', () => {
  let context: TestContext;
  let free: number;

  beforeEach(async () => {
    free = Infinity;
    context = await createTestContext({ TRUST_PROXY: '1' }, { markingOptions: { freeBytes: async () => free, waitMs: 5 } });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await context.close();
  });

  const add = (content: Buffer, name = 'livre.epub', ownerId = context.adminId) =>
    ingestBook(context.epub, { ownerId, uploadPath: stageUpload(context, content), originalName: name });

  /** Comme l'a laissé une version antérieure : le fichier ne porte pas l'identifiant. */
  async function addOld(options: Parameters<typeof buildEpub>[0], ownerId = context.adminId) {
    const book = await add(await buildEpub({ withCover: false, ...options }), 'livre.epub', ownerId);
    const file = fileOf(book);
    const archive = await ZipArchive.open(file);
    const { opfPath, opfXml } = await readEpubPackage(archive);
    const temp = path.join(context.config.tmpDir, 'ancien.epub');
    await archives.rewriteArchive(archive, temp, new Map([[opfPath, Buffer.from(opfXml.replace(/\n\s*<dc:identifier>urn:elzevir:[^<]*<\/dc:identifier>/, ''))]]));
    archive.close();
    cpSync(temp, file);
    rmSync(temp);
    return forget(book);
  }

  /** Aligne la base sur le fichier d'un livre jamais marqué. */
  async function forget(book: { id: number; book_id: number; file_path: string }) {
    const hash = await md5File(fileOf(book));
    const { partialMd5File } = await import('../src/epub/hash.js');
    context.db.prepare('UPDATE books SET file_hash_md5 = ?, file_size = ?, uuid_in_file = 0 WHERE id = ?').run(hash, readFileSync(fileOf(book)).length, book.book_id);
    context.db.prepare('UPDATE document_hashes SET hash_md5 = ?, partial_md5 = ? WHERE book_id = ?').run(hash, await partialMd5File(fileOf(book)), book.book_id);
    return context.books.findById(context.adminId, book.id) ?? context.books.findById(context.memberId, book.id)!;
  }

  const fileOf = (book: { file_path: string }) => path.join(context.config.booksDir, book.file_path);
  const row = (bookId: number) => context.db.prepare('SELECT * FROM books WHERE id = ?').get(bookId) as Record<string, unknown>;
  const overview = () => context.marking.overview(context.adminId);
  async function finished() {
    while (overview().run?.state === 'running') await new Promise((resolve) => setTimeout(resolve, 5));
    return overview();
  }
  const mark = () => {
    context.marking.start();
    return finished();
  };
  async function opfOf(book: { file_path: string }) {
    const archive = await ZipArchive.open(fileOf(book));
    try {
      return (await readEpubPackage(archive)).opfXml;
    } finally {
      archive.close();
    }
  }

  it('un livre importé porte déjà son identifiant ; un CBZ reste tel que reçu jusqu’au marquage', async () => {
    const book = await add(await buildEpub());
    expect(parseOpf(await opfOf(book)).elzevirId).toBe(context.books.uuidOf(book.book_id));
    const comic = await zip({ '1.png': PNG_1X1 });
    const cbz = await add(comic, 'Bande 1.cbz');
    expect(readFileSync(fileOf(cbz)).equals(comic)).toBe(true);
    expect(overview()).toMatchObject({ run: null, total: 2, marked: 1 });
  });

  it('marque EPUB et CBZ, garde l’ancienne empreinte et ne change rien d’autre', async () => {
    const book = await addOld({ title: 'Ancien' });
    const comic = await zip({ '1.png': PNG_1X1, 'ComicInfo.xml': '<?xml version="1.0"?>\n<ComicInfo><Title>Un</Title><Autre>1</Autre></ComicInfo>' });
    const cbz = await add(comic, 'un.cbz');
    const bare = await add(await zip({ '1.png': PNG_1X1, '2.png': PNG_1X1 }), 'Bande 2.cbz');
    const before = [book, cbz, bare].map(({ book_id: id }) => row(id));
    const opf = await opfOf(book);
    expect(opf).not.toContain('urn:elzevir');

    expect(await mark()).toMatchObject({ run: { state: 'done' }, total: 3, marked: 3, unmodifiable: 0, failed: 0, issues: [] });
    for (const old of before) {
      const now = row(old['id'] as number);
      const { file_hash_md5: hash, file_size: size, ...rest } = now;
      const { file_hash_md5: oldHash, file_size: _size, ...oldRest } = old;
      expect(rest).toEqual({ ...oldRest, uuid_in_file: 1 });
      expect(await md5File(fileOf(now as { file_path: string }))).toBe(hash);
      expect(readFileSync(fileOf(now as { file_path: string }))).toHaveLength(size as number);
      expect(context.books.findByHash(context.adminId, oldHash as string)?.book_id).toBe(old['id']);
    }
    expect(isMarkedCopy(opf, await opfOf(book), context.books.uuidOf(book.book_id))).toBe(true);
    const { comicInfo } = await inspectCbz(fileOf(cbz));
    expect(comicInfo!.toString()).toBe(`<?xml version="1.0"?>\n<ComicInfo><Title>Un</Title><Autre>1</Autre></ComicInfo>\n<!-- urn:elzevir:${context.books.uuidOf(cbz.book_id)} -->\n`);
    expect(readFileSync(fileOf(cbz)).subarray(0, comic.length).equals(comic)).toBe(true);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);

    // Relancé, il n'a plus rien à faire ; corrigé, un livre garde son identifiant, une seule fois.
    expect(await mark()).toMatchObject({ marked: 3 });
    const edited = await editBook(context.epub, context.adminId, book.id, { title: 'Corrigé' });
    expect(count(await opfOf(edited), 'urn:elzevir:')).toBe(1);
    const comicEdited = await editBook(context.epub, context.adminId, cbz.id, { title: 'Deux' });
    expect(comicEdited.details_in_file).toBe(true);
    expect(count((await inspectCbz(fileOf(cbz))).comicInfo!.toString(), 'urn:elzevir:')).toBe(1);
  });

  it('laisse intact ce qui est abîmé, hors norme, modifié ou absent, et dit pourquoi', async () => {
    const good = await addOld({ chapterText: 'bon' });
    const damaged = await addOld({ chapterText: 'x'.repeat(5000), title: 'Abîmé' });
    const flipped = readFileSync(fileOf(damaged));
    // Un octet du chapitre compressé : l'archive s'ouvre encore, son contenu est faux.
    const chapter = flipped.indexOf('OEBPS/ch1.xhtml') + 'OEBPS/ch1.xhtml'.length;
    flipped[chapter + 20]! ^= 0xff;
    writeFileSync(fileOf(damaged), flipped);
    await forget(damaged);
    const truncated = await addOld({ chapterText: 'tronqué', title: 'Tronqué' });
    writeFileSync(fileOf(truncated), readFileSync(fileOf(truncated)).subarray(0, 700));
    await forget(truncated);
    const changed = await addOld({ chapterText: 'changé', title: 'Changé' });
    appendFileSync(fileOf(changed), 'x');
    const missing = await addOld({ chapterText: 'absent', title: 'Absent' });
    unlinkSync(fileOf(missing));
    const odd = await add(await zip({ '1.png': PNG_1X1 }, 'commentaire'), 'Hors norme.cbz');
    const unreadable = await add(await zip({ '1.png': PNG_1X1, 'ComicInfo.xml': '<ComicInfo><Title>' }), 'Illisible.cbz');
    const theirs = await addOld({ chapterText: 'à eux', title: 'Livre privé' }, context.memberId);
    appendFileSync(fileOf(theirs), 'x');
    const intact = [damaged, truncated, changed, odd, unreadable, theirs].map((book) => ({ book, bytes: readFileSync(fileOf(book)) }));

    const result = await mark();
    expect(result).toMatchObject({ run: { state: 'done' }, total: 8, marked: 1, unmodifiable: 4, failed: 3 });
    expect(Object.fromEntries(result.issues.map(({ id, reason }) => [id, reason]))).toEqual({
      [damaged.id]: 'damaged', [truncated.id]: 'damaged', [changed.id]: 'changed', [missing.id]: 'missing', [odd.id]: 'archive', [unreadable.id]: 'comicInfo',
    });
    expect(JSON.stringify(result)).not.toContain('Livre privé');
    for (const { book, bytes } of intact) expect(readFileSync(fileOf(book)).equals(bytes)).toBe(true);
    expect(row(good.book_id)).toMatchObject({ uuid_in_file: 1 });
    expect(readdirSync(context.config.tmpDir)).toEqual([]);

    // Le fichier est réparé : un nouveau lancement le prend.
    writeFileSync(fileOf(changed), readFileSync(fileOf(changed)).subarray(0, -1));
    expect(await mark()).toMatchObject({ marked: 2, unmodifiable: 4, failed: 2 });
  });

  it('un fichier produit incorrect ne remplace rien', async () => {
    const book = await addOld({});
    const before = readFileSync(fileOf(book));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const real = archives.rewriteArchive;
    const wrong: Array<(xml: string) => string> = [(xml) => xml.replace('BookId', 'Autre'), (xml) => xml.replace(/urn:elzevir:/, 'urn:autre:')];
    for (const alter of wrong) {
      vi.spyOn(archives, 'rewriteArchive').mockImplementation((archive, file, replaced) =>
        real(archive, file, new Map([...replaced].map(([name, content]) => [name, Buffer.from(alter(content.toString()))]))),
      );
      const { failed, issues } = await mark();
      vi.restoreAllMocks();
      // Sans la substitution (module ES figé), le livre serait marqué : le test doit alors échouer.
      expect({ failed, issues }).toMatchObject({ failed: 1, issues: [{ reason: 'error' }] });
      expect(readFileSync(fileOf(book)).equals(before)).toBe(true);
    }
  });

  it('disque presque plein : s’arrête sans toucher au livre, puis reprend', async () => {
    const books = [await addOld({ chapterText: '1' }), await addOld({ chapterText: '2' })];
    const before = books.map((book) => readFileSync(fileOf(book)));
    free = 1000;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await mark()).toMatchObject({ run: { state: 'space' }, marked: 0, failed: 0 });
    books.forEach((book, i) => expect(readFileSync(fileOf(book)).equals(before[i]!)).toBe(true));
    free = Infinity;
    // Place perdue en cours d'écriture : même arrêt, même reprise.
    vi.spyOn(context.books, 'beginEpubWrite').mockImplementationOnce(() => {
      throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
    });
    expect(await mark()).toMatchObject({ run: { state: 'space' }, marked: 0, failed: 0 });
    expect(readFileSync(fileOf(books[0]!)).equals(before[0]!)).toBe(true);
    expect(await mark()).toMatchObject({ run: { state: 'done' }, marked: 2 });
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('un échec au moment d’enregistrer remet l’ancien fichier', async () => {
    const book = await addOld({});
    const before = readFileSync(fileOf(book));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const real = context.books.markFile.bind(context.books);
    vi.spyOn(context.books, 'markFile').mockImplementationOnce((id, version, commitFile) =>
      real(id, version, () => {
        commitFile(); // le fichier est remplacé…
        throw new Error('COMMIT refusé');
      }),
    );
    expect(await mark()).toMatchObject({ failed: 1 });
    expect(readFileSync(fileOf(book)).equals(before)).toBe(true);
    expect(context.books.listEpubWrites()).toEqual([]);
    expect(row(book.book_id)).toMatchObject({ file_hash_md5: book.file_hash_md5, uuid_in_file: 0 });
    expect(await mark()).toMatchObject({ marked: 1 });
  });

  it('attend la fin d’une sauvegarde, et s’arrête sur demande', async () => {
    await addOld({});
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const backup = (context.serverBackups as unknown as { exclusive: (task: () => Promise<void>) => Promise<void> }).exclusive(() => held);
    context.marking.start();
    expect(() => context.marking.start()).toThrow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(overview()).toMatchObject({ waiting: true, marked: 0, run: { state: 'running' } });
    await context.marking.stop();
    expect(overview()).toMatchObject({ waiting: false, marked: 0, run: { state: 'stopped' } });
    context.marking.start();
    release();
    await backup;
    expect(await finished()).toMatchObject({ marked: 1, run: { state: 'done' } });
  });

  it('un accusé de réception de la version d’avant le marquage vaut pour la nouvelle, pas après une correction', async () => {
    const book = await addOld({});
    const flagged = () => context.books.findById(context.adminId, book.id)!.sync_enabled;
    const partial = context.db.prepare<[string], { p: string }>('SELECT partial_md5 AS p FROM document_hashes WHERE hash_md5 = ?').get(book.file_hash_md5)!.p;
    context.books.setSyncEnabled(context.adminId, book.id, true);
    await mark();
    expect(flagged()).toBe(true);
    context.books.markDelivered(context.adminId, [partial]);
    expect(flagged()).toBe(false);
    context.books.setSyncEnabled(context.adminId, book.id, true);
    await editBook(context.epub, context.adminId, book.id, { title: 'Corrigé' });
    context.books.markDelivered(context.adminId, [partial]);
    expect(flagged()).toBe(true);
  });

  it('est réservé aux administrateurs', async () => {
    const member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    expect((await member.request('GET', '/api/library-marking')).status).toBe(403);
    expect((await member.request('POST', '/api/library-marking/start')).status).toBe(403);
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await addOld({});
    expect((await admin.request('POST', '/api/library-marking/start')).status).toBe(202);
    await finished();
    expect((await admin.request('GET', '/api/library-marking')).body).toMatchObject({ marked: 1, run: { state: 'done' }, waiting: false });
    expect((await admin.request('POST', '/api/library-marking/stop')).body).toMatchObject({ run: { state: 'done' } });
  });

  describe('doublon probable', () => {
    it('signale un livre visible du compte qui porte le même identifiant, sans rien fusionner', async () => {
      const book = await add(await buildEpub({ title: 'Original' }));
      // Le même, passé par un autre logiciel : même identifiant, autre contenu.
      const archive = await ZipArchive.open(fileOf(book));
      const { opfPath, opfXml } = await readEpubPackage(archive);
      const temp = path.join(context.config.tmpDir, 'copie');
      await archives.rewriteArchive(archive, temp, new Map([[opfPath, Buffer.from(opfXml.replace('Pocket', 'Ailleurs'))]]));
      archive.close();
      const copy = readFileSync(temp);
      rmSync(temp);
      const admin = new ApiClient(context.baseUrl);
      await admin.login(ADMIN_USER, ADMIN_PASSWORD);
      const response = await admin.upload(copy);
      expect(response).toMatchObject({ status: 201, body: { probable_duplicate: { id: book.id, title: book.title } } });
      const { id } = response.body as { id: number };
      expect(id).not.toBe(book.id);
      expect((await admin.request('GET', `/api/books/${id}`)).body).toMatchObject({ probable_duplicate: { id: book.id } });
      expect((await admin.request('GET', `/api/books/${book.id}`)).body).toMatchObject({ probable_duplicate: null });
      const own = context.books.findById(context.adminId, id)!;
      expect(parseOpf(await opfOf(own)).elzevirId).toBe(context.books.uuidOf(own.book_id));
      expect(context.books.uuidOf(own.book_id)).not.toBe(context.books.uuidOf(book.book_id));

      // Un compte qui ne voit pas l'original n'en apprend rien.
      const member = new ApiClient(context.baseUrl);
      await member.login(MEMBER_USER, MEMBER_PASSWORD);
      expect((await member.upload(copy)).body).toMatchObject({ probable_duplicate: null });
      context.books.softDelete(context.adminId, book.id);
      expect((await admin.request('GET', `/api/books/${id}`)).body).toMatchObject({ probable_duplicate: null });
    });

    it('vaut aussi pour un CBZ marqué', async () => {
      const cbz = await add(await zip({ '1.png': PNG_1X1 }), 'Bande 1.cbz');
      await mark();
      const { comicInfo } = await inspectCbz(fileOf(cbz));
      const copy = await add(await zip({ '1.png': PNG_1X1, 'ComicInfo.xml': comicInfo! }), 'Copie.cbz');
      expect(context.books.findProbableDuplicate(context.adminId, copy.id)).toEqual({ id: cbz.id, title: cbz.title });
      await mark();
      expect(count((await inspectCbz(fileOf(copy))).comicInfo!.toString(), 'urn:elzevir:')).toBe(1);
    });
  });
});

describe('Écriture d’un livre : processus tué', () => {
  const SCRIPT = path.join(import.meta.dirname, 'helpers/mark-crash.ts');
  const crash = (...args: string[]): Promise<boolean> =>
    new Promise((resolve, reject) => {
      execFile(process.execPath, ['--import', 'tsx', SCRIPT, ...args], (error, _out, stderr) => {
        if (!error) resolve(false);
        else if (error.signal === 'SIGKILL') resolve(true);
        else reject(new Error(stderr));
      });
    });

  it('à chaque étape, chaque livre redémarre dans une version entière, et le marquage reprend', { timeout: 300_000 }, async () => {
    const context = await createTestContext();
    const root = mkdtempSync(path.join(os.tmpdir(), 'mark-crash-'));
    try {
      const { adminId, epub } = context;
      const files = [
        [await buildEpub({ title: 'Un', withCover: false }), 'un.epub'],
        [await zip({ '1.png': PNG_1X1 }), 'deux.cbz'],
        [await buildEpub({ title: 'Trois', chapterText: 'trois' }), 'trois.epub'],
      ] as const;
      const books: BookRecord[] = [];
      for (const [content, name] of files) books.push(await ingestBook(epub, { ownerId: adminId, uploadPath: stageUpload(context, content), originalName: name }));
      // L'identifiant du fichier n'est plus celui de la base : ils sont à marquer de nouveau.
      context.db.prepare("UPDATE books SET uuid = replace(uuid, substr(uuid, 1, 8), '00000000') || '', uuid_in_file = 0").run();
      const before = books.map(({ file_hash_md5: hash }) => hash);
      context.db.pragma('wal_checkpoint(TRUNCATE)');
      const start = path.join(root, 'départ');
      cpSync(context.config.dataDir, start, { recursive: true });

      async function check(dataDir: string): Promise<{ finished: number; marked: number }> {
        for (const name of readdirSync(path.join(dataDir, 'tmp'))) rmSync(path.join(dataDir, 'tmp', name));
        const db = openDatabase(path.join(dataDir, 'elzevir.db'));
        try {
          const repo = new BooksRepo(db);
          const ctx = { tmpDir: path.join(dataDir, 'tmp'), booksDir: path.join(dataDir, 'books'), coversDir: path.join(dataDir, 'covers'), books: repo };
          const { finished, failed } = await settleInterruptedEpubWrites(ctx);
          expect(failed).toBe(0);
          expect((await undoInterruptedWrites(repo, ctx.booksDir)).failed).toBe(0);
          expect(repo.listEpubWrites()).toEqual([]);
          expect(repo.listCbzWrites()).toEqual([]);
          let marked = 0;
          for (const [i, { id, book_id: bookId }] of books.entries()) {
            const found = repo.findById(adminId, id)!;
            const file = path.join(ctx.booksDir, found.file_path);
            expect(await md5File(file)).toBe(found.file_hash_md5);
            expect(readFileSync(file)).toHaveLength(found.file_size);
            expect(repo.findByHash(adminId, before[i]!)?.id).toBe(id);
            const { uuid_in_file: inFile } = db.prepare('SELECT uuid_in_file FROM books WHERE id = ?').get(bookId) as { uuid_in_file: number };
            marked += inFile;
            expect(inFile === 1).toBe(found.file_hash_md5 !== before[i]);
          }
          return { finished, marked };
        } finally {
          db.close();
        }
      }

      let rolledForward = 0;
      const seen = new Set<number>();
      const run = async (step: number): Promise<boolean> => {
        const dataDir = path.join(root, `marquage-${step}`);
        cpSync(start, dataDir, { recursive: true });
        const killed = await crash(dataDir, String(step));
        const { finished, marked } = await check(dataDir);
        rolledForward += finished;
        seen.add(marked);
        if (killed) {
          // Repris, il va au bout.
          expect(await crash(dataDir, '0')).toBe(false);
          expect((await check(dataDir)).marked).toBe(3);
        }
        rmSync(dataDir, { recursive: true });
        return killed;
      };
      for (let step = 1, going = true; going; step += 6) going = (await Promise.all([0, 1, 2, 3, 4, 5].map((more) => run(step + more)))).every(Boolean);
      expect(rolledForward).toBeGreaterThanOrEqual(2);
      expect([...seen].sort()).toEqual([0, 1, 2, 3]);

      // Même protection pour une correction.
      let corrected = 0;
      for (let step = 1, killed = true; killed; step += 1) {
        const dataDir = path.join(root, `correction-${step}`);
        cpSync(start, dataDir, { recursive: true });
        killed = await crash(dataDir, String(step), String(adminId), String(books[0]!.id), JSON.stringify({ title: 'Corrigé' }));
        await check(dataDir);
        const db = openDatabase(path.join(dataDir, 'elzevir.db'));
        const found = new BooksRepo(db).findById(adminId, books[0]!.id)!;
        db.close();
        const archive = await ZipArchive.open(path.join(dataDir, 'books', found.file_path));
        expect(parseOpf((await readEpubPackage(archive)).opfXml).title).toBe(found.title);
        archive.close();
        if (found.title === 'Corrigé') corrected += 1;
      }
      expect(corrected).toBeGreaterThanOrEqual(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
      await context.close();
    }
  });
});

