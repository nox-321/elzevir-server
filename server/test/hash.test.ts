import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { editBook } from '../src/epub/edit.js';
import { md5File } from '../src/epub/hash.js';
import { ingestEpub } from '../src/epub/ingest.js';
import { parseOpf } from '../src/epub/opf.js';
import { ZipArchive, readEpubPackage } from '../src/epub/unzip.js';
import { HttpError } from '../src/lib/errors.js';
import { createTestContext, stageUpload, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

describe('hash MD5 et alias', () => {
  let context: TestContext;
  beforeAll(async () => {
    context = await createTestContext();
  });
  afterAll(async () => {
    await context.close();
  });

  const ingest = async (options: Parameters<typeof buildEpub>[0], name = 'livre.epub') =>
    ingestEpub(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(context, await buildEpub(options)),
      originalName: name,
    });

  const hashRows = (bookId: number) =>
    context.db.prepare('SELECT hash_md5, is_current FROM document_hashes WHERE book_id = ? ORDER BY created_at, rowid').all(bookId) as Array<{
      hash_md5: string;
      is_current: number;
    }>;

  it("enregistre le MD5 du fichier final et l'alias courant dans la même transaction", async () => {
    const book = await ingest({ chapterText: 'hash-1' });
    const onDisk = await md5File(path.join(context.config.booksDir, book.file_path));
    expect(book.file_hash_md5).toBe(onDisk);
    expect(book.file_size).toBe(readFileSync(path.join(context.config.booksDir, book.file_path)).length);
    expect(hashRows(book.id)).toEqual([{ hash_md5: onDisk, is_current: 1 }]);
  });

  it('reconnaît un livre importé avant l’identifiant, connu sous l’empreinte de son fichier sans lui', async () => {
    const own = await createTestContext();
    try {
      const input = await buildEpub({ chapterText: 'stable' });
      const create = vi.spyOn(own.books, 'createWithHash');
      const add = (ownerId: number) => ingestEpub(own.epub, { ownerId, uploadPath: stageUpload(own, input), originalName: 'a.epub' });
      await add(own.adminId);
      const { received: _received, uuid: _uuid, unmarked_md5: unmarked, ...book } = create.mock.calls[0]![1];
      own.db.exec('DELETE FROM books');
      // Tel que l'a laissé une version antérieure : ni identifiant dans le fichier, ni empreinte d'origine.
      const old = own.books.createWithHash(own.adminId, { ...book, file_hash_md5: unmarked!, cover: null });
      expect((await add(own.memberId)).file_hash_md5).toBe(old.file_hash_md5);
      expect(own.db.prepare('SELECT COUNT(*) AS n FROM books').get()).toEqual({ n: 1 });
    } finally {
      await own.close();
    }
  });

  it("l'édition réécrit l'OPF, change le hash et conserve l'ancien en alias (is_current = 0)", async () => {
    const book = await ingest({ chapterText: 'edit-1' });
    const oldHash = book.file_hash_md5;
    const filePath = path.join(context.config.booksDir, book.file_path);

    const updated = await editBook(context.epub, context.adminId, book.id, { title: 'Nouveau titre', series: 'Saga', series_index: 2 });

    expect(updated.title).toBe('Nouveau titre');
    expect(updated.file_hash_md5).not.toBe(oldHash);
    expect(updated.file_path).toBe(book.file_path);
    expect(await md5File(filePath)).toBe(updated.file_hash_md5);
    expect(updated.file_size).toBe(readFileSync(filePath).length);
    expect(hashRows(book.id)).toEqual([
      { hash_md5: oldHash, is_current: 0 },
      { hash_md5: updated.file_hash_md5, is_current: 1 },
    ]);
    expect(context.books.findByHash(context.adminId, oldHash)?.id).toBe(book.id);

    const archive = await ZipArchive.open(filePath);
    try {
      const meta = parseOpf((await readEpubPackage(archive)).opfXml);
      expect(meta.title).toBe('Nouveau titre');
      expect(meta.series).toEqual({ name: 'Saga', index: 2 });
      expect(archive.entries[0]?.name).toBe('mimetype');
      expect(archive.entries[0]?.compressionMethod).toBe(0);
    } finally {
      archive.close();
    }
  });

  it('une édition sans effet ne change pas le hash', async () => {
    const book = await ingest({ chapterText: 'edit-noop' });
    const updated = await editBook(context.epub, context.adminId, book.id, { title: book.title });
    expect(updated.file_hash_md5).toBe(book.file_hash_md5);
    expect(hashRows(book.id)).toHaveLength(1);
  });

  it("autorise le retour à une version antérieure : l'ancien hash redevient courant", async () => {
    const book = await ingest({ chapterText: 'edit-revert' });
    const filePath = path.join(context.config.booksDir, book.file_path);
    const original = readFileSync(filePath);
    const files = readdirSync(context.config.booksDir);
    const edited = await editBook(context.epub, context.adminId, book.id, { title: 'Autre titre' });

    const reverted = await editBook(context.epub, context.adminId, book.id, { title: book.title });
    expect(reverted).toMatchObject({ title: book.title, file_hash_md5: book.file_hash_md5, file_size: book.file_size });
    expect(readFileSync(filePath).equals(original)).toBe(true);
    expect(context.books.listHashes(context.adminId, book.id)).toEqual([
      { hash_md5: book.file_hash_md5, is_current: 1 },
      { hash_md5: edited.file_hash_md5, is_current: 0 },
    ]);

    const again = await editBook(context.epub, context.adminId, book.id, { title: 'Autre titre' });
    expect(again.file_hash_md5).toBe(edited.file_hash_md5);
    expect(hashRows(book.id)).toHaveLength(2);
    expect(readdirSync(context.config.booksDir)).toEqual(files);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('annule tout le retour en arrière si le remplacement du fichier échoue', async () => {
    const book = await ingest({ chapterText: 'revert-rollback' });
    const edited = await editBook(context.epub, context.adminId, book.id, { title: 'Version 2' });
    const before = hashRows(book.id);
    expect(() =>
      context.books.updateWithNewHash(context.adminId, book.id, book, { hashMd5: book.file_hash_md5, size: 1 }, () => {
        throw new Error('disque plein');
      }),
    ).toThrow('disque plein');
    expect(hashRows(book.id)).toEqual(before);
    expect(context.books.findById(context.adminId, book.id)).toEqual(edited);
  });

  it('deux exemplaires corrigés à l’identique restent deux fichiers distincts', async () => {
    const other = await ingest({ title: 'Premier', chapterText: 'collision' });
    const book = await ingest({ title: 'Second', chapterText: 'collision' });
    const edited = await editBook(context.epub, context.adminId, book.id, { title: other.title });
    expect(edited.file_hash_md5).not.toBe(other.file_hash_md5);
  });

  it("refuse (409) le contenu d'un autre livre du compte et ne laisse aucune trace", async () => {
    const other = await ingest({ title: 'Premier', chapterText: 'collision-2' });
    const book = await ingest({ title: 'Second', chapterText: 'collision-2' });
    const before = hashRows(book.id);
    const commit = vi.fn();
    expect(() => context.books.updateWithNewHash(context.adminId, book.id, book, { hashMd5: other.file_hash_md5, size: 1 }, commit)).toThrow(HttpError);
    expect(commit).not.toHaveBeenCalled();
    expect(hashRows(book.id)).toEqual(before);
    expect(context.books.findById(context.adminId, book.id)).toEqual(book);
  });

  it("le contenu du livre privé d'un autre compte n'est ni refusé ni révélé, y compris en y revenant", async () => {
    const other = await ingest({ title: 'Privé', chapterText: 'secret' });
    const mine = await ingestEpub(context.epub, {
      ownerId: context.memberId,
      uploadPath: stageUpload(context, await buildEpub({ title: 'À moi', chapterText: 'secret' })),
      originalName: 'mien.epub',
    });
    const edit = (title: string) => editBook(context.epub, context.memberId, mine.id, { title });
    const first = await edit('Privé');
    expect(first.file_hash_md5).not.toBe(other.file_hash_md5);
    expect((await edit('À moi')).file_hash_md5).toBe(mine.file_hash_md5);
    expect((await edit('Privé')).file_hash_md5).not.toBe(other.file_hash_md5);
    expect(hashRows(other.id)).toEqual([{ hash_md5: other.file_hash_md5, is_current: 1 }]);
  });

  it('annule toute la transaction si le remplacement du fichier échoue', async () => {
    const book = await ingest({ chapterText: 'edit-rollback' });
    const fields = { ...book, sort_title: book.sort_title, title: 'Ne doit pas apparaître' };
    expect(() =>
      context.books.updateWithNewHash(context.adminId, book.id, fields, { hashMd5: 'f'.repeat(32), size: 1 }, () => {
        throw new Error('disque plein');
      }),
    ).toThrow('disque plein');
    const after = context.books.findById(context.adminId, book.id);
    expect(after?.title).toBe(book.title);
    expect(after?.file_hash_md5).toBe(book.file_hash_md5);
    expect(hashRows(book.id)).toEqual([{ hash_md5: book.file_hash_md5, is_current: 1 }]);
  });

  it("n'édite pas le livre d'un autre compte", async () => {
    const book = await ingest({ chapterText: 'edit-owner' });
    const error = await editBook(context.epub, context.memberId, book.id, { title: 'Intrusion' }).catch((e: unknown) => e);
    expect((error as HttpError).status).toBe(404);
    expect(context.books.findById(context.adminId, book.id)?.title).toBe(book.title);
  });
});
