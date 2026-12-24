import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { editBook } from '../src/epub/edit.js';
import { md5File } from '../src/epub/hash.js';
import { ingestEpub } from '../src/epub/ingest.js';
import { ProgressRepo } from '../src/repos/progress.js';
import { createTestContext, stageUpload, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

describe('Retour à une version antérieure, deux détenteurs', () => {
  let context: TestContext;
  let progress: ProgressRepo;
  let epub: Buffer;

  beforeEach(async () => {
    context = await createTestContext();
    progress = new ProgressRepo(context.db);
    epub = await buildEpub({ title: 'Version A', chapterText: 'retour' });
  });
  afterEach(async () => {
    await context.close();
  });

  const ingest = (ownerId: number) =>
    ingestEpub(context.epub, { ownerId, uploadPath: stageUpload(context, epub), originalName: 'livre.epub' });
  const edit = async (ownerId: number, id: number, title: string) =>
    (await editBook(context.epub, ownerId, id, { title })).file_hash_md5;
  const known = (ownerId: number, id: number) => context.books.listHashes(ownerId, id).map((row) => row.hash_md5);
  const partialOf = (hash: string) =>
    context.db.prepare<[string], { partial_md5: string }>('SELECT partial_md5 FROM document_hashes WHERE hash_md5 = ?').get(hash)!.partial_md5;

  it('garde la progression de chacun, envoyée sous chaque empreinte', async () => {
    const { adminId, memberId } = context;
    const mine = await ingest(adminId);
    const theirs = await ingest(memberId);
    let clock = 1_000;
    const push = (userId: number, document: string, percentage: number) =>
      progress.record(userId, { document, progress: 'x', percentage, device: 'PB', device_id: '1', updated_at: ++clock });
    /** Chaque empreinte, complète ou partielle, mène au livre et à la dernière position du compte. */
    const expectAttached = (admin: number, member: number, hashes: string[]) => {
      for (const document of hashes.flatMap((hash) => [hash, partialOf(hash)])) {
        expect(progress.findBookId(adminId, document)).toBe(mine.id);
        expect(progress.findBookId(memberId, document)).toBe(theirs.id);
        expect(progress.resolve(adminId, document)?.percentage).toBe(admin);
        expect(progress.resolve(memberId, document)?.percentage).toBe(member);
      }
    };

    const a = mine.file_hash_md5;
    push(adminId, a, 0.1);
    push(memberId, partialOf(a), 0.2);
    const b = await edit(adminId, mine.id, 'Version B');
    expectAttached(0.1, 0.2, [a, b]);
    push(adminId, partialOf(b), 0.3);
    push(memberId, b, 0.4);

    // L'autre détenteur revient en arrière.
    expect(await edit(memberId, theirs.id, 'Version A')).toBe(a);
    expectAttached(0.3, 0.4, [a, b]);
    push(adminId, partialOf(a), 0.5);
    push(memberId, a, 0.6);
    expectAttached(0.5, 0.6, [a, b]);

    expect(await edit(adminId, mine.id, 'Version B')).toBe(b);
    expectAttached(0.5, 0.6, [a, b]);

    const files = readdirSync(context.config.booksDir);
    expect(files).toHaveLength(1);
    expect(await md5File(path.join(context.config.booksDir, files[0]!))).toBe(b);
    expect(readdirSync(context.config.tmpDir)).toEqual([]);
  });

  it('un détenteur arrivé avant le retour garde les versions qu’il a connues', async () => {
    const { adminId, memberId } = context;
    const mine = await ingest(adminId);
    const a = mine.file_hash_md5;
    const theirs = await ingest(memberId); // arrivé sous A
    const b = await edit(adminId, mine.id, 'Version B');
    const c = await edit(adminId, mine.id, 'Version C');
    await edit(adminId, mine.id, 'Version A');
    expect(known(memberId, theirs.id)[0]).toBe(a);
    expect(known(memberId, theirs.id).sort()).toEqual([a, b, c].sort());
    expect(known(adminId, mine.id).sort()).toEqual([a, b, c].sort());
  });

  it('un détenteur arrivé après le retour ne voit pas les corrections précédentes', async () => {
    const { adminId, memberId } = context;
    const mine = await ingest(adminId);
    const a = mine.file_hash_md5;
    await edit(adminId, mine.id, 'Version B');
    await edit(adminId, mine.id, 'Version A');
    const theirs = await ingest(memberId);
    expect(known(memberId, theirs.id)).toEqual([a]);
  });

  it('revenir à une version masquée réussit sans la révéler ni marquer le fichier', async () => {
    const { adminId, memberId } = context;
    const mine = await ingest(adminId);
    const a = mine.file_hash_md5;
    const hidden = await edit(adminId, mine.id, 'Version H');
    const b = await edit(adminId, mine.id, 'Version B');
    const theirs = await ingest(memberId); // arrivé sous B : A et H lui sont masquées
    expect(known(memberId, theirs.id)).toEqual([b]);

    expect(await edit(memberId, theirs.id, 'Version A')).toBe(a);
    expect(known(memberId, theirs.id)).toEqual([a, b]);
    expect(known(memberId, theirs.id)).not.toContain(hidden);
    // Aucun commentaire ZIP : la longueur, en fin de fichier, est nulle.
    const file = readFileSync(path.join(context.config.booksDir, mine.file_path));
    expect(file.readUInt16LE(file.length - 2)).toBe(0);
    expect(file.readUInt32LE(file.length - 22)).toBe(0x06054b50);
  });
});
