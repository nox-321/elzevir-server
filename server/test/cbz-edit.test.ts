import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZipFile, type EndOptions } from 'yazl';
import { inspectCbz } from '../src/cbz/archive.js';
import { writeComicInfo, type ComicDetails } from '../src/cbz/comic-info.js';
import { undoInterruptedWrites } from '../src/cbz/edit.js';
import { readComicMetadata } from '../src/cbz/metadata.js';
import { openComic } from '../src/cbz/stream.js';
import { openDatabase } from '../src/db.js';
import { editBook, type BookPatch } from '../src/epub/edit.js';
import { md5File } from '../src/epub/hash.js';
import { ingestBook } from '../src/epub/ingest.js';
import { BooksRepo } from '../src/repos/books.js';
import { ProgressRepo } from '../src/repos/progress.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, createTestContext, stageUpload, type TestContext } from './helpers/context.js';
import { PNG_1X1 } from './helpers/epub-fixture.js';

const COMIC_INFO = `<?xml version="1.0"?>
<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Title>Âme rouge</Title>
  <Series>Blacksad</Series>
  <Number>3</Number>
  <Volume>2005</Volume>
  <Writer>Juan Díaz Canales</Writer>
  <Penciller>Juanjo Guarnido</Penciller>
  <Inker>Juanjo Guarnido</Inker>
  <Manga>No</Manga>
  <Pages>
    <Page Image="0" Type="FrontCover" />
    <Page Image="1" Bookmark="a > b" />
  </Pages>
  <Inconnu a="1"><![CDATA[<Title>piège</Title>]]></Inconnu>
</ComicInfo>
`;

const DETAILS: ComicDetails = {
  title: 'Âme rouge',
  authors: ['Juan Díaz Canales', 'Juanjo Guarnido'],
  series: 'Blacksad',
  series_index: 3,
  language: null,
  isbn: null,
  publisher: null,
  published_date: null,
  description: null,
};

function zip(entries: Record<string, Buffer | string>, options: Partial<EndOptions> = {}): Promise<Buffer> {
  const archive = new ZipFile();
  for (const [name, content] of Object.entries(entries)) archive.addBuffer(Buffer.from(content), name);
  archive.end(options as EndOptions);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
}

describe('ComicInfo.xml : écriture', () => {
  const write = (current: string | Buffer | null, changes: Partial<ComicDetails>) =>
    writeComicInfo(current === null ? null : Buffer.from(current), { ...DETAILS, ...changes })?.toString() ?? null;
  const read = (xml: string) => readComicMetadata(Buffer.from(xml), 'n.cbz').book;

  it('ne change rien quand il dit déjà la bonne chose', () => {
    expect(write(COMIC_INFO, {})).toBeNull();
  });

  it('ne touche qu’au champ corrigé', () => {
    expect(write(COMIC_INFO, { title: 'Titre <neuf> & "sûr"\u0001' })).toBe(
      COMIC_INFO.replace('Âme rouge', 'Titre &lt;neuf&gt; &amp; "sûr"'),
    );
  });

  it('ajoute les champs absents à leur place et les relit', () => {
    const xml = write(COMIC_INFO, {
      language: 'fr',
      isbn: '9782205055641',
      publisher: 'Dargaud',
      published_date: '2005-11-04',
      description: 'Ligne 1\nLigne 2',
      series_index: 3.5,
    })!;
    expect(read(xml)).toMatchObject({
      language: 'fr', isbn: '9782205055641', publisher: 'Dargaud', publishedDate: '2005-11-04', description: 'Ligne 1\nLigne 2', seriesIndex: 3.5,
    });
    expect(xml.match(/<(\w+)>/g)?.slice(0, 9)).toEqual(['<Title>', '<Series>', '<Number>', '<Volume>', '<Summary>', '<Year>', '<Month>', '<Day>', '<Writer>']);
    expect(xml).toContain('<![CDATA[<Title>piège</Title>]]>');
    expect(xml).toContain('Bookmark="a > b"');
  });

  it('retire un champ vidé, sans que le tome revienne par Volume', () => {
    const xml = write(COMIC_INFO.replace('2005', '3'), { series: null, series_index: null })!;
    expect(xml).not.toMatch(/<(Series|Number|Volume)>/);
    expect(read(xml)).toMatchObject({ series: null, seriesIndex: null });
    expect(write(COMIC_INFO, { series_index: null })).toContain('<Volume>2005</Volume>');
  });

  it('garde les rôles des auteurs', () => {
    const xml = write(COMIC_INFO, { authors: ['Juanjo Guarnido', 'Autre Nom'] })!;
    expect(xml).toContain('<Writer>Autre Nom</Writer>');
    expect(xml).toContain('<Penciller>Juanjo Guarnido</Penciller>');
    expect(write(COMIC_INFO, { authors: [] })).not.toMatch(/<(Writer|Penciller)>/);
  });

  it('crée un fichier complet quand il est absent ou illisible', () => {
    for (const current of [null, '<ComicInfo><Title>', `<!DOCTYPE x>${COMIC_INFO.slice(22)}`]) {
      const xml = write(current, {})!;
      expect(read(xml)).toMatchObject({ title: 'Âme rouge', series: 'Blacksad', seriesIndex: 3 });
      expect(read(xml).authors).toHaveLength(2);
    }
  });

  it('relit les autres encodages et écrit en UTF-8', () => {
    const latin = Buffer.from(COMIC_INFO.replace('"1.0"', '"1.0" encoding="ISO-8859-1"'), 'latin1');
    const xml = write(latin, { publisher: 'É' })!;
    expect(xml).toContain('encoding="utf-8"');
    expect(xml).toContain('Âme rouge');
    const utf16 = Buffer.from(`\ufeff${COMIC_INFO.replace('"1.0"', '"1.0" encoding="utf-16"')}`, 'utf16le');
    expect(write(utf16, { publisher: 'É' })).toContain('Âme rouge');
  });
});

describe('Correction d’un CBZ', () => {
  let context: TestContext;
  let original: Buffer;

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    original = await zip({ '1.png': PNG_1X1, 'ComicInfo.xml': COMIC_INFO, '2.png': PNG_1X1 });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await context.close();
  });

  const add = (content = original, name = 'blacksad.cbz', ownerId = context.adminId) =>
    ingestBook(context.epub, { ownerId, uploadPath: stageUpload(context, content), originalName: name });
  const edit = (id: number, patch: BookPatch) => editBook(context.epub, context.adminId, id, patch);
  const fileOf = (book: { file_path: string }) => path.join(context.config.booksDir, book.file_path);
  const bytesOf = (book: { file_path: string }) => readFileSync(fileOf(book));
  const pending = () => context.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM cbz_writes').get()!.n;
  const partials = (hash: string) =>
    context.db.prepare<[string], { partial_md5: string }>('SELECT partial_md5 FROM document_hashes WHERE hash_md5 = ?').get(hash)!.partial_md5;

  it('écrit la fiche à la suite du fichier reçu, intact', async () => {
    const book = await add();
    const edited = await edit(book.id, { title: 'Rouge', publisher: 'Dargaud' });
    const content = bytesOf(book);
    expect(content.subarray(0, original.length).equals(original)).toBe(true);
    expect(edited).toMatchObject({ details_in_file: true, file_size: content.length, file_hash_md5: await md5File(fileOf(book)) });
    expect(edited.file_hash_md5).not.toBe(book.file_hash_md5);
    const { comicInfo } = await inspectCbz(fileOf(book));
    expect(comicInfo!.toString()).toContain('<Inconnu a="1">');
    expect(readComicMetadata(comicInfo, 'x.cbz').book).toMatchObject({ title: 'Rouge', publisher: 'Dargaud', series: 'Blacksad' });
    expect(pending()).toBe(0);
  });

  it('ne grossit pas à chaque correction, et retrouve chaque version à l’identique', async () => {
    const book = await add();
    const b = await edit(book.id, { title: 'AAAA' });
    for (let i = 0; i < 20; i += 1) await edit(book.id, { title: `T${100 + i}` });
    expect(statSync(fileOf(book)).size).toBe(b.file_size);
    expect((await edit(book.id, { title: 'AAAA' })).file_hash_md5).toBe(b.file_hash_md5);
    const back = await edit(book.id, { title: 'Âme rouge' });
    // La fiche d'origine, plus l'identifiant du livre.
    const { comicInfo } = await inspectCbz(fileOf(book));
    expect(comicInfo!.toString()).toBe(`${COMIC_INFO}<!-- urn:elzevir:${context.books.uuidOf(book.book_id)} -->\n`);
    expect(bytesOf(book).subarray(0, original.length).equals(original)).toBe(true);
    await edit(book.id, { title: 'AAAA' });
    expect((await edit(book.id, { title: 'Âme rouge' })).file_hash_md5).toBe(back.file_hash_md5);
  });

  it('ajoute un ComicInfo.xml à une archive qui n’en a pas, et le vide au retour', async () => {
    const bare = await zip({ '1.png': PNG_1X1 });
    const book = await add(bare, 'Blacksad 03.cbz');
    await edit(book.id, { description: 'Résumé' });
    const { comicInfo } = await inspectCbz(fileOf(book));
    expect(readComicMetadata(comicInfo, 'x.cbz').book).toMatchObject({ series: 'Blacksad', seriesIndex: 3, description: 'Résumé' });
    await edit(book.id, { description: null });
    expect((await inspectCbz(fileOf(book))).comicInfo!.toString()).not.toMatch(/<(Summary|Title|Series)>/);
    expect(bytesOf(book).subarray(0, bare.length).equals(bare)).toBe(true);
  });

  it('remplace un ComicInfo.xml illisible sans le perdre', async () => {
    const broken = await zip({ '1.png': PNG_1X1, 'dossier/ComicInfo.xml': '<ComicInfo><Title>' });
    const book = await add(broken, 'Titre.cbz');
    expect((await edit(book.id, { title: 'Autre' })).details_in_file).toBe(true);
    expect((await inspectCbz(fileOf(book))).comicInfo!.toString()).toContain('<Title>Autre</Title>');
    await edit(book.id, { title: 'Titre' });
    expect(bytesOf(book).equals(broken)).toBe(true);
  });

  it('ne touche pas au fichier pour un nom de tri', async () => {
    const book = await add();
    const edited = await edit(book.id, { authors: book.authors.map(({ name }) => ({ name, file_as: 'Z' })) });
    expect(edited).toMatchObject({ file_hash_md5: book.file_hash_md5, details_in_file: true });
    expect(edited.authors[0]?.file_as).toBe('Z');
  });

  it('laisse intacte une archive hors de l’ordinaire et le dit', async () => {
    const plain = { '1.png': PNG_1X1 };
    const cases = [
      await zip(plain, { comment: 'commentaire' }),
      await zip(plain, { forceZip64Format: true }),
      Buffer.concat([Buffer.from('PK\x03\x04avant'), await zip(plain)]),
      Buffer.concat([await zip(plain), Buffer.from('après')]),
    ];
    let accepted = 0;
    for (const [i, content] of cases.entries()) {
      const book = await add(content, `Cas ${i}.cbz`).catch(() => null);
      if (!book) continue; // Refusé dès l'envoi : rien à protéger.
      accepted += 1;
      const edited = await edit(book.id, { title: 'Corrigé' });
      expect(edited).toMatchObject({ title: 'Corrigé', details_in_file: false, file_hash_md5: book.file_hash_md5 });
      expect(bytesOf(book).equals(content)).toBe(true);
    }
    expect(accepted).toBeGreaterThanOrEqual(2);
  });

  it('ne modifie pas un fichier changé hors d’Elzevir', async () => {
    const book = await add();
    const changed = Buffer.from(original);
    changed[60]! ^= 1;
    writeFileSync(fileOf(book), changed);
    expect((await edit(book.id, { title: 'Corrigé' })).details_in_file).toBe(false);
    expect(bytesOf(book).equals(changed)).toBe(true);
  });

  it('remet le fichier et la fiche en l’état quand l’écriture échoue', async () => {
    const book = await add();
    const b = await edit(book.id, { title: 'Version B' });
    const before = bytesOf(book);
    vi.spyOn(context.books, 'updateWithNewHash').mockImplementation(() => {
      throw new Error('base pleine');
    });
    await expect(edit(book.id, { title: 'Un titre nettement plus long' })).rejects.toThrow('base pleine');
    expect(bytesOf(book).equals(before)).toBe(true);
    expect(pending()).toBe(0);
    expect(context.books.findById(context.adminId, book.id)).toMatchObject({ title: 'Version B', file_hash_md5: b.file_hash_md5 });
  });

  it('disque en panne : la bonne version reste téléchargeable, puis revient à la correction suivante', async () => {
    const book = await add();
    await edit(book.id, { title: 'Version B' });
    const before = bytesOf(book);
    const probe = await open(fileOf(book));
    const files = Object.getPrototypeOf(probe) as { sync: () => Promise<void> };
    await probe.close();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = vi.spyOn(files, 'sync').mockRejectedValue(new Error('EIO'));
    await expect(edit(book.id, { title: 'C' })).rejects.toThrow('EIO');
    broken.mockRestore();
    expect(pending()).toBe(1);
    appendFileSync(fileOf(book), 'débris');
    expect((await download(book.id)).equals(before)).toBe(true);
    expect((await edit(book.id, { title: 'D' })).details_in_file).toBe(true);
    expect(pending()).toBe(0);
    expect((await inspectCbz(fileOf(book))).comicInfo!.toString()).toContain('<Title>D</Title>');
  });

  it('un livre supprimé pendant l’écriture ne ressuscite pas', async () => {
    const book = await add();
    const begin = context.books.beginCbzWrite.bind(context.books);
    vi.spyOn(context.books, 'beginCbzWrite').mockImplementation((...args) => {
      begin(...args);
      context.books.softDelete(context.adminId, book.id);
      context.books.purgeEntry(book.id);
      rmSync(fileOf(book));
    });
    await expect(edit(book.id, { title: 'X' })).rejects.toMatchObject({ status: 404 });
    expect(() => statSync(fileOf(book))).toThrow();
    expect(pending()).toBe(0);
  });

  it('rend unique une version qui existe, cachée, dans un autre livre', async () => {
    const book = await add();
    const b = await edit(book.id, { title: 'Version B' });
    const content = bytesOf(book);
    context.books.softDelete(context.adminId, book.id);
    context.books.purgeEntry(book.id);
    rmSync(fileOf(book));
    await add(content, 'b.cbz', context.memberId); // le contenu de B devient un livre à part, chez l'autre compte
    const again = await add();
    const edited = await edit(again.id, { title: 'Version B' });
    expect(edited.details_in_file).toBe(true);
    expect(edited.file_hash_md5).not.toBe(b.file_hash_md5);
    expect((await inspectCbz(fileOf(again))).comicInfo!.toString()).toContain('Version B');
  });

  async function download(id: number, during?: () => Promise<unknown>): Promise<Buffer> {
    const { stream } = await openComic(context.books, context.config.booksDir, () => context.books.findById(context.adminId, id)!);
    await during?.();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  it('un téléchargement commencé avant une correction livre la version annoncée', async () => {
    const book = await add();
    expect((await download(book.id, () => edit(book.id, { title: 'B' }))).equals(original)).toBe(true);
    const b = bytesOf(book);
    expect((await download(book.id, () => edit(book.id, { title: 'Une version C plus longue' }))).equals(b)).toBe(true);
    const c = bytesOf(book);
    expect((await download(book.id, () => edit(book.id, { title: 'Âme rouge' }))).equals(c)).toBe(true);
  });

  it('OPDS et web livrent la version courante, avec son empreinte', async () => {
    const book = await add();
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    const saved = await admin.request('PATCH', `/api/books/${book.id}`, { json: { title: 'Par le site' } });
    expect(saved.body).toMatchObject({ title: 'Par le site', details_in_file: true });
    await admin.request('PATCH', `/api/books/${book.id}/sync`, { json: { enabled: true } });
    const basic = `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64')}`;
    const addresses = [`/opds/download/${book.id}.cbz`, `/api/books/${book.id}/file`];
    for (const address of addresses) {
      for (const method of ['HEAD', 'GET']) {
        const response = await fetch(`${context.baseUrl}${address}`, {
          method,
          headers: { authorization: basic, cookie: admin.cookie, 'x-forwarded-proto': 'https' },
        });
        const data = Buffer.from(await response.arrayBuffer());
        expect(response.status).toBe(200);
        expect(response.headers.get('content-length')).toBe(String(bytesOf(book).length));
        expect(response.headers.get('etag')).toBe(`"${await md5File(fileOf(book))}"`);
        if (method === 'GET') expect(data.equals(bytesOf(book))).toBe(true);
      }
    }
  });

  describe('reprise d’un téléchargement', () => {
    const basic = `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64')}`;
    let id: number;
    let addresses: string[];
    let cookie: string;

    beforeEach(async () => {
      ({ id } = await add());
      context.books.setSyncEnabled(context.adminId, id, true);
      addresses = [`/opds/download/${id}.cbz`, `/api/books/${id}/file`];
      const admin = new ApiClient(context.baseUrl);
      await admin.login(ADMIN_USER, ADMIN_PASSWORD);
      ({ cookie } = admin);
    });

    async function get(address: string, headers: Record<string, string>) {
      const response = await fetch(`${context.baseUrl}${address}`, {
        headers: { authorization: basic, cookie, 'x-forwarded-proto': 'https', 'x-elzevir-ack': '1', ...headers },
      });
      const data = Buffer.from(await response.arrayBuffer());
      await new Promise((resolve) => setTimeout(resolve, 30)); // la fin de l'envoi est notée après la dernière donnée
      return { status: response.status, data, range: response.headers.get('content-range'), etag: response.headers.get('etag'), length: response.headers.get('content-length') };
    }
    const received = () => context.db.prepare('SELECT hash_md5 FROM received_files').all().length;
    const current = () => context.books.findById(context.adminId, id)!;

    it('envoie la partie demandée, de part et d’autre de la fin réécrite', async () => {
      await edit(id, { title: 'B' });
      const bytes = bytesOf(current());
      const etag = `"${current().file_hash_md5}"`;
      const size = bytes.length;
      for (const address of addresses) {
        for (const [asked, start, end] of [
          ['0-', 0, size], ['10-', 10, size], [`${original.length - 5}-`, original.length - 5, size], [`${original.length + 5}-`, original.length + 5, size],
          [`${size - 1}-`, size - 1, size], ['3-9', 3, 10], ['-7', size - 7, size], [`5-${size * 2}`, 5, size],
        ] as Array<[string, number, number]>) {
          const part = await get(address, { range: `bytes=${asked}`, 'if-range': etag });
          expect(part).toMatchObject({ status: 206, etag, range: `bytes ${start}-${end - 1}/${size}`, length: String(end - start) });
          expect(part.data.equals(bytes.subarray(start, end))).toBe(true);
        }
      }
    });

    it('repart du début si le livre a été corrigé, et reprend la version annoncée', async () => {
      const etag = `"${current().file_hash_md5}"`;
      await edit(id, { title: 'B' });
      for (const address of addresses) {
        const whole = await get(address, { range: 'bytes=10-', 'if-range': etag });
        expect(whole).toMatchObject({ status: 200, range: null, etag: `"${current().file_hash_md5}"` });
        expect(whole.data.equals(bytesOf(current()))).toBe(true);
      }
      const next = `"${current().file_hash_md5}"`;
      expect((await get(addresses[0]!, { range: 'bytes=10-', 'if-range': next })).data.equals(bytesOf(current()).subarray(10))).toBe(true);
    });

    it('une correction pendant la reprise n’en change pas la version', async () => {
      const part = { start: original.length - 10, end: original.length };
      const { stream } = await openComic(context.books, context.config.booksDir, current, () => part);
      await edit(id, { title: 'B' });
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks).equals(original.subarray(part.start))).toBe(true);
    });

    it('refuse une partie hors du fichier, ignore une demande multiple ou illisible', async () => {
      for (const address of addresses) {
        expect(await get(address, { range: `bytes=${original.length}-` })).toMatchObject({ status: 416, range: `bytes */${original.length}` });
        for (const range of ['bytes=0-1,4-5', 'pages=1-2', 'bytes=x']) expect((await get(address, { range })).status).toBe(200);
      }
    });

    it('ne note la version reçue qu’une fois la fin envoyée à qui avait le début', async () => {
      const etag = `"${current().file_hash_md5}"`;
      await get(addresses[0]!, { range: 'bytes=0-9' });
      await get(addresses[0]!, { range: 'bytes=10-' });
      expect(received()).toBe(0);
      await get(addresses[0]!, { range: 'bytes=10-', 'if-range': etag });
      expect(received()).toBe(1);
      expect(current().sync_enabled).toBe(true);
      await get(addresses[0]!, { range: 'bytes=10-', 'if-range': etag, 'x-elzevir-ack': '0', 'user-agent': 'KOReader/2026.07.1' });
      expect(current().sync_enabled).toBe(false);
    });
  });

  it('garde la progression et l’inventaire de toutes les versions, et ne recoche rien', async () => {
    const book = await add();
    const progress = new ProgressRepo(context.db);
    const { adminId } = context;
    progress.record(adminId, { document: partials(book.file_hash_md5), progress: '4', percentage: 0.4, device: 'V', device_id: '1', updated_at: 1 });
    const b = await edit(book.id, { title: 'B' });
    const c = await edit(book.id, { title: 'C' });
    for (const hash of [book, b, c].map((version) => version.file_hash_md5)) {
      expect(progress.findBookId(adminId, hash)).toBe(book.id);
      expect(progress.findBookId(adminId, partials(hash))).toBe(book.id);
    }
    expect(progress.latestForBook(adminId, book.id)?.percentage).toBe(0.4);
    expect(c.sync_enabled).toBe(false);
    expect(context.books.listHashes(adminId, book.id)).toHaveLength(3);
  });

  it('un accusé de l’ancienne version ne décoche pas la nouvelle, même à empreinte partielle égale', async () => {
    // Un gros fichier n'est échantillonné que loin de sa fin : toutes ses versions ont la même empreinte partielle.
    const large = await zip({ '1.png': PNG_1X1, '2.png': Buffer.concat([PNG_1X1, randomBytes(100_000)]) });
    const book = await add(large, 'Gros.cbz');
    const { adminId } = context;
    const flagged = () => context.books.findById(adminId, book.id)!.sync_enabled;
    const hash = partials(book.file_hash_md5);
    context.books.setSyncEnabled(adminId, book.id, true);
    context.books.markReceived(adminId, book.file_hash_md5);
    const b = await edit(book.id, { title: 'B' });
    expect(partials(b.file_hash_md5)).toBe(hash);
    context.books.markDelivered(adminId, [hash]);
    expect(flagged()).toBe(true);
    context.books.markReceived(adminId, b.file_hash_md5);
    context.books.markDelivered(adminId, [hash]);
    expect(flagged()).toBe(false);
  });
});

describe('Correction d’un CBZ : processus tué', () => {
  const SCRIPT = path.join(import.meta.dirname, 'helpers/cbz-crash.ts');

  /** `true` si le processus est mort en route, `false` s'il a fini la correction. */
  const crash = (...args: string[]): Promise<boolean> =>
    new Promise((resolve, reject) => {
      execFile(process.execPath, ['--import', 'tsx', SCRIPT, ...args], (error, _out, stderr) => {
        if (!error) resolve(false);
        else if (error.signal === 'SIGKILL') resolve(true);
        else reject(new Error(stderr));
      });
    });

  it('à chaque étape, le livre redémarre dans une version entière', { timeout: 120_000 }, async () => {
    const context = await createTestContext();
    const root = mkdtempSync(path.join(os.tmpdir(), 'cbz-crash-'));
    try {
      const { adminId, epub } = context;
      const original = await zip({ '1.png': PNG_1X1, 'ComicInfo.xml': COMIC_INFO });
      const book = await ingestBook(epub, { ownerId: adminId, uploadPath: stageUpload(context, original), originalName: 'a.cbz' });
      const save = (name: string) => {
        context.db.pragma('wal_checkpoint(TRUNCATE)');
        cpSync(context.config.dataDir, path.join(root, name), { recursive: true });
      };
      save('reçu');
      await editBook(epub, adminId, book.id, { title: 'Version B' });
      save('corrigé');

      const scenarios = [
        { from: 'reçu', title: 'Première correction' },
        { from: 'corrigé', title: 'Correction suivante, plus longue' },
        { from: 'corrigé', title: 'C' },
        { from: 'corrigé', title: 'Âme rouge' }, // retour à la fiche reçue
      ];
      const outcomes = await Promise.all(
        scenarios.map(async ({ from, title }, number) => {
          let undone = 0;
          let kept = 0;
          for (let step = 1; ; step += 0.5) {
            const dataDir = path.join(root, `${number}-${step}`);
            cpSync(path.join(root, from), dataDir, { recursive: true });
            const killed = await crash(dataDir, String(adminId), String(book.id), JSON.stringify({ title }), String(step));
            const db = openDatabase(path.join(dataDir, 'elzevir.db'));
            const books = new BooksRepo(db);
            const interrupted = books.listCbzWrites().length;
            expect(await undoInterruptedWrites(books, path.join(dataDir, 'books'))).toEqual({ restored: interrupted, failed: 0 });
            expect(books.listCbzWrites()).toEqual([]);
            const found = books.findById(adminId, book.id)!;
            const file = path.join(dataDir, 'books', found.file_path);
            expect(await md5File(file)).toBe(found.file_hash_md5);
            expect(statSync(file).size).toBe(found.file_size);
            const { comicInfo } = await inspectCbz(file);
            expect(readComicMetadata(comicInfo, 'x.cbz').book.title).toBe(found.title);
            db.close();
            undone += interrupted;
            if (found.title === title) kept += 1;
            if (!killed && Number.isInteger(step)) return { undone, kept };
          }
        }),
      );
      for (const { undone, kept } of outcomes) {
        expect(undone).toBeGreaterThanOrEqual(3);
        expect(kept).toBeGreaterThanOrEqual(2);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
      await context.close();
    }
  });
});
