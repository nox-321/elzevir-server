import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { XMLValidator } from 'fast-xml-parser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestEpub } from '../src/epub/ingest.js';
import { OpfError, parseOpf, rewriteOpf } from '../src/epub/opf.js';
import { ZipArchive } from '../src/epub/unzip.js';
import { HttpError } from '../src/lib/errors.js';
import { OPF_PATH, PNG_1X1, UNTOUCHED_OPF_FRAGMENTS, buildEpub, buildOpf } from './helpers/epub-fixture.js';
import { createTestContext, stageUpload, type TestContext } from './helpers/context.js';

describe('parseOpf', () => {
  it('extrait les métadonnées principales', () => {
    const meta = parseOpf(buildOpf({ series: { name: 'Dune', index: 3 } }));
    expect(meta.title).toBe('DUNE - TOME 3 LES ENFANTS DE DUNE (French Edition)');
    expect(meta.creators).toEqual([{ name: 'FRANK HERBERT', fileAs: null, role: 'aut' }]);
    expect(meta.language).toBe('fra');
    expect(meta.isbn).toBe('9780306406157');
    expect(meta.publisher).toBe('Pocket');
    expect(meta.date).toBe('2019-05-02T10:00:00+00:00');
    expect(meta.series).toEqual({ name: 'Dune', index: 3 });
    expect(meta.coverHref).toBe('images/cover.png');
  });

  it('lit la série EPUB 3 (belongs-to-collection + group-position) et les file-as par refines', () => {
    const xml = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:isbn:9780306406157</dc:identifier>
    <dc:title id="t1">Titre</dc:title>
    <dc:creator id="a1">Frank Herbert</dc:creator>
    <meta refines="#a1" property="file-as">Herbert, Frank</meta>
    <meta property="belongs-to-collection" id="c1">Dune</meta>
    <meta refines="#c1" property="collection-type">series</meta>
    <meta refines="#c1" property="group-position">2.5</meta>
  </metadata>
  <manifest><item id="c" href="c.jpg" media-type="image/jpeg" properties="cover-image"/></manifest>
</package>`;
    const meta = parseOpf(xml);
    expect(meta.series).toEqual({ name: 'Dune', index: 2.5 });
    expect(meta.creators[0]?.fileAs).toBe('Herbert, Frank');
    expect(meta.isbn).toBe('9780306406157');
    expect(meta.coverHref).toBe('c.jpg');
  });

  it('rejette un OPF mal formé ou sans metadata', () => {
    expect(() => parseOpf('<package><metadata></package>')).toThrow(OpfError);
    expect(() => parseOpf('<package xmlns="http://www.idpf.org/2007/opf"></package>')).toThrow(OpfError);
  });
});

describe('rewriteOpf', () => {
  const original = buildOpf();

  it('relit et réécrit sans rien modifier quand aucune édition n’est demandée', () => {
    expect(rewriteOpf(original, {})).toBe(original);
  });

  it('ne modifie que les nœuds ciblés', () => {
    const output = rewriteOpf(original, {
      title: 'Les enfants de Dune',
      authors: [{ name: 'Frank Herbert', file_as: 'Herbert, Frank' }],
      language: 'fr',
    });
    expect(XMLValidator.validate(output)).toBe(true);
    for (const fragment of UNTOUCHED_OPF_FRAGMENTS) expect(output).toContain(fragment);
    expect(output).toContain('<dc:title>Les enfants de Dune</dc:title>');
    expect(output).toContain('<dc:creator opf:role="aut" opf:file-as="Herbert, Frank">Frank Herbert</dc:creator>');
    expect(output).toContain('<dc:language>fr</dc:language>');
    const expected = original
      .replace('DUNE - TOME 3 LES ENFANTS DE DUNE (French Edition)', 'Les enfants de Dune')
      .replace('<dc:creator opf:role="aut">FRANK HERBERT</dc:creator>', '<dc:creator opf:role="aut" opf:file-as="Herbert, Frank">Frank Herbert</dc:creator>')
      .replace('<dc:language>fra</dc:language>', '<dc:language>fr</dc:language>');
    expect(output).toBe(expected);
  });

  it('échappe les caractères spéciaux', () => {
    const output = rewriteOpf(original, { title: 'Tom & Jerry <1> "x"', authors: [{ name: 'A "B"', file_as: 'B, A & "C"' }] });
    expect(XMLValidator.validate(output)).toBe(true);
    const meta = parseOpf(output);
    expect(meta.title).toBe('Tom & Jerry <1> "x"');
    expect(meta.creators[0]).toMatchObject({ name: 'A "B"', fileAs: 'B, A & "C"' });
  });

  it("ajoute la série Calibre et déclare l'espace de noms calibre", () => {
    const output = rewriteOpf(original, { series: { name: 'Dune', index: 3 } });
    expect(output).toContain('xmlns:calibre="http://calibre.kovidgoyal.net/2009/metadata"');
    expect(output).toContain('<meta name="calibre:series" content="Dune"/>');
    expect(output).toContain('<meta name="calibre:series_index" content="3"/>');
    expect(parseOpf(output).series).toEqual({ name: 'Dune', index: 3 });
    expect(XMLValidator.validate(output)).toBe(true);
  });

  it("ajoute aussi la forme EPUB 3 pour un OPF 3.0 et la relit", () => {
    const output = rewriteOpf(buildOpf({ version: '3.0' }), { series: { name: 'Dune', index: 3 } });
    expect(output).toContain('property="belongs-to-collection"');
    expect(output).toContain('property="group-position"');
    expect(parseOpf(output).series).toEqual({ name: 'Dune', index: 3 });
  });

  it('met à jour puis supprime une série existante', () => {
    const withSeries = buildOpf({ series: { name: 'Dune', index: 3 } });
    const updated = rewriteOpf(withSeries, { series: { name: 'Cycle de Dune', index: 4 } });
    expect(parseOpf(updated).series).toEqual({ name: 'Cycle de Dune', index: 4 });
    expect(updated.match(/calibre:series"/g)).toHaveLength(1);
    const removed = rewriteOpf(updated, { series: null });
    expect(parseOpf(removed).series).toBeNull();
    expect(removed).not.toContain('calibre:series');
    expect(XMLValidator.validate(removed)).toBe(true);
  });

  it('gère plusieurs auteurs (ajout et suppression)', () => {
    const two = rewriteOpf(original, {
      authors: [
        { name: 'Frank Herbert', file_as: 'Herbert, Frank' },
        { name: 'Brian Herbert', file_as: 'Herbert, Brian' },
      ],
    });
    expect(parseOpf(two).creators.map((creator) => creator.name)).toEqual(['Frank Herbert', 'Brian Herbert']);
    const one = rewriteOpf(two, { authors: [{ name: 'Brian Herbert', file_as: 'Herbert, Brian' }] });
    expect(parseOpf(one).creators).toHaveLength(1);
    expect(XMLValidator.validate(one)).toBe(true);
  });

  it("insère un nœud absent (éditeur, langue) et supprime sur null", () => {
    const bare = buildOpf({ title: 'T' }).replace('    <dc:publisher>Pocket</dc:publisher>\n', '');
    const added = rewriteOpf(bare, { publisher: 'Folio', description: 'Un résumé' });
    expect(parseOpf(added).publisher).toBe('Folio');
    expect(parseOpf(added).description).toBe('Un résumé');
    expect(parseOpf(rewriteOpf(added, { publisher: null })).publisher).toBeNull();
  });

  it("normalise l'ISBN sans jamais toucher l'identifiant unique", () => {
    const output = rewriteOpf(original, { isbn: '9780306406157' });
    expect(output).toContain('<dc:identifier opf:scheme="ISBN">9780306406157</dc:identifier>');
    expect(output).toContain('urn:uuid:12345678-1234-1234-1234-123456789abc');
    expect(rewriteOpf(output, { isbn: '9780306406157' })).toBe(output);

    const isbnAsUniqueId = original.replace('id="BookId" opf:scheme="UUID">urn:uuid:12345678-1234-1234-1234-123456789abc', 'id="BookId">978-0-306-40615-7');
    expect(rewriteOpf(isbnAsUniqueId, { isbn: '9780306406157' })).toContain('<dc:identifier id="BookId">978-0-306-40615-7</dc:identifier>');
  });
});

describe('pipeline d’import (archive)', () => {
  let context: TestContext;
  beforeAll(async () => {
    context = await createTestContext();
  });
  afterAll(async () => {
    await context.close();
  });

  const storedFiles = (): string[] => readdirSync(context.config.booksDir);

  it('réécrit l’EPUB : mimetype en premier et non compressé, OPF bien formé, autres nœuds intacts', async () => {
    const input = await buildEpub({ mimetypeLast: true });
    const book = await ingestEpub(context.epub, { ownerId: context.adminId, uploadPath: stageUpload(context, input), originalName: 'dune.epub' });

    expect(book.title).toBe('Les enfants de dune');
    expect(book.series).toBe('Dune');
    expect(book.series_index).toBe(3);
    expect(book.authors).toEqual([{ name: 'Frank Herbert', file_as: 'Herbert, Frank' }]);
    expect(book.file_path).toBe('Herbert, Frank - Dune 03 - Les enfants de dune.epub');
    expect(book.status).toBe('to_read');
    expect(book.status_source).toBe('kosync');

    const output = readFileSync(path.join(context.config.booksDir, book.file_path));
    expect(output.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
    expect(output.readUInt16LE(8)).toBe(0); // méthode « stored »
    expect(output.readUInt16LE(28)).toBe(0); // aucun champ extra
    expect(output.subarray(30, 38).toString('latin1')).toBe('mimetype');
    expect(output.subarray(38, 58).toString('latin1')).toBe('application/epub+zip');

    const archive = await ZipArchive.open(path.join(context.config.booksDir, book.file_path));
    try {
      expect(archive.entries[0]?.name).toBe('mimetype');
      expect(archive.entries[0]?.compressionMethod).toBe(0);
      expect(archive.entries.map((entry) => entry.name).sort()).toEqual(
        ['META-INF/container.xml', 'mimetype', OPF_PATH, 'OEBPS/ch1.xhtml', 'OEBPS/images/cover.png'].sort(),
      );
      const opf = (await archive.read(OPF_PATH, 1_000_000)).toString('utf8');
      expect(XMLValidator.validate(opf)).toBe(true);
      for (const fragment of UNTOUCHED_OPF_FRAGMENTS) expect(opf).toContain(fragment);
      expect(opf).toContain('<dc:title>Les enfants de dune</dc:title>');
      expect(opf).toContain('xmlns:calibre=');
      expect(archive.find(OPF_PATH)?.compressionMethod).toBe(8);
      expect(archive.find('OEBPS/ch1.xhtml')?.compressionMethod).toBe(8);
      expect(archive.find('OEBPS/images/cover.png')?.compressionMethod).toBe(0);
      expect((await archive.read('OEBPS/images/cover.png', 1_000_000)).equals(PNG_1X1)).toBe(true);
      expect((await archive.read('OEBPS/ch1.xhtml', 1_000_000)).toString('utf8')).toContain('Chapitre un');
    } finally {
      archive.close();
    }
  });

  let hasUnzip = true;
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
  } catch {
    hasUnzip = false;
  }
  it.skipIf(!hasUnzip)('produit une archive valide pour `unzip -t`', async () => {
    const input = await buildEpub({ chapterText: 'Autre texte' });
    const book = await ingestEpub(context.epub, { ownerId: context.adminId, uploadPath: stageUpload(context, input), originalName: 'x.epub' });
    const report = execFileSync('unzip', ['-t', path.join(context.config.booksDir, book.file_path)]).toString();
    expect(report).toContain('No errors detected');
  });

  it('extrait la couverture selon le format réel', async () => {
    const input = await buildEpub({ chapterText: 'Couverture' });
    const book = await ingestEpub(context.epub, { ownerId: context.adminId, uploadPath: stageUpload(context, input), originalName: 'c.epub' });
    expect(book.cover_path).toBe(`${book.id}.png`);
    expect(readFileSync(path.join(context.config.coversDir, `${book.id}.png`)).equals(PNG_1X1)).toBe(true);
  });

  it('ajoute un suffixe -2 en cas de collision de nom', async () => {
    const options = { title: 'Collision', creators: ['Anne Autrice'], chapterText: 'A' };
    const first = await ingestEpub(context.epub, { ownerId: context.adminId, uploadPath: stageUpload(context, await buildEpub(options)), originalName: 'a.epub' });
    const second = await ingestEpub(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(context, await buildEpub({ ...options, chapterText: 'B' })),
      originalName: 'b.epub',
    });
    expect(first.file_path).toBe('Autrice, Anne - Collision.epub');
    expect(second.file_path).toBe('Autrice, Anne - Collision-2.epub');
  });

  it('refuse un doublon (409 avec l’id existant) sans rien laisser sur disque', async () => {
    const input = await buildEpub({ title: 'Doublon', chapterText: 'D' });
    const first = await ingestEpub(context.epub, { ownerId: context.adminId, uploadPath: stageUpload(context, input), originalName: 'd.epub' });
    const before = storedFiles();
    const error = await ingestEpub(context.epub, { ownerId: context.adminId, uploadPath: stageUpload(context, input), originalName: 'd.epub' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(409);
    expect((error as HttpError).details['existing_book_id']).toBe(first.id);
    expect(storedFiles()).toEqual(before);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it.each([
    ['archive qui n’est pas un ZIP', () => Promise.resolve(Buffer.from('ceci n’est pas un epub')), /ZIP/],
    ['mimetype invalide', () => buildEpub({ mimetype: 'application/zip' }), /MIME/],
    ['container.xml absent', () => buildEpub({ omitContainer: true }), /container\.xml/],
  ])('échoue proprement : %s', async (_name, build, message) => {
    const before = storedFiles();
    const countBefore = (context.db.prepare('SELECT COUNT(*) AS n FROM books').get() as { n: number }).n;
    const error = await ingestEpub(context.epub, { ownerId: context.adminId, uploadPath: stageUpload(context, await build()), originalName: 'mauvais.epub' }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(422);
    expect((error as HttpError).message).toMatch(message);
    expect(storedFiles()).toEqual(before);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
    expect((context.db.prepare('SELECT COUNT(*) AS n FROM books').get() as { n: number }).n).toBe(countBefore);
  });
});
