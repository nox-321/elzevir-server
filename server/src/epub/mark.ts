import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { removeQuiet } from '../lib/atomic.js';
import type { BookRecord } from '../repos/books.js';
import { rewriteArchive } from './archive.js';
import { md5File, partialMd5File } from './hash.js';
import { OpfError, isMarkedCopy, parseOpf, rewriteOpf } from './opf.js';
import { replaceEpub } from './replace.js';
import type { EpubContext } from './types.js';
import { EpubFormatError, ZipArchive, readEpubPackage } from './unzip.js';

/** `changed` : fichier modifié hors d'Elzevir ; `damaged` : contenu abîmé ; `format` : archive que l'on ne sait pas réécrire. */
export type EpubMarkOutcome = 'marked' | 'changed' | 'damaged' | 'format';

/** Contenu total au-delà duquel un livre n'est pas vérifié, donc pas marqué. */
const MAX_CONTENT_BYTES = 4 * 1024 ** 3;

/** Décompresse chaque fichier de l'archive et compare sa somme de contrôle à celle annoncée. */
async function isSound(archive: ZipArchive): Promise<boolean> {
  try {
    for (const entry of archive.entries) {
      let crc = 0;
      for await (const chunk of await archive.openContent(entry)) crc = crc32(chunk as Buffer, crc);
      if (crc !== entry.crc32) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Le fichier produit est-il `source` avec l'identifiant en plus, et rien d'autre de changé ? Tout est relu depuis le disque. */
async function isFaithful(source: ZipArchive, opf: { opfPath: string; opfXml: string }, file: string, uuid: string): Promise<boolean> {
  const copy = await ZipArchive.open(file);
  try {
    const inOrder = [...source.entries].sort((a, b) => Number(b.name === 'mimetype') - Number(a.name === 'mimetype'));
    const same =
      copy.entries.length === inOrder.length &&
      copy.entries.every(({ name, crc32: crc, uncompressedSize }, index) => {
        const original = inOrder[index];
        // `mimetype` et l'OPF sont comparés plus bas.
        return original?.name === name && (name === 'mimetype' || name === opf.opfPath || (original.crc32 === crc && original.uncompressedSize === uncompressedSize));
      });
    if (!same || !(await isSound(copy))) return false;
    const produced = await readEpubPackage(copy);
    return (
      produced.opfPath === opf.opfPath &&
      isMarkedCopy(opf.opfXml, produced.opfXml, uuid) &&
      parseOpf(produced.opfXml).isbn === parseOpf(opf.opfXml).isbn
    );
  } finally {
    copy.close();
  }
}

/**
 * Écrit l'identifiant du livre dans son EPUB, sans rien changer d'autre. Au moindre doute, sur le fichier d'origine comme sur le
 * fichier produit, rien n'est remplacé. À appeler sous `serializeBook`.
 */
export async function markEpub(ctx: EpubContext, book: Pick<BookRecord, 'book_id' | 'file_path' | 'file_hash_md5'>): Promise<EpubMarkOutcome> {
  const bookFile = path.join(ctx.booksDir, book.file_path);
  if ((await md5File(bookFile)) !== book.file_hash_md5) return 'changed';
  const temp = path.join(ctx.tmpDir, `${randomUUID()}.epub`);
  const uuid = ctx.books.uuidOf(book.book_id);
  let archive: ZipArchive | undefined;
  try {
    archive = await ZipArchive.open(bookFile).catch((error: unknown) => {
      if (error instanceof EpubFormatError) return undefined;
      throw error;
    });
    if (!archive) return 'damaged';
    const { entries } = archive;
    const unusual =
      new Set(entries.map(({ name }) => name)).size !== entries.length ||
      entries.some(({ isEncrypted }) => isEncrypted) ||
      entries.reduce((total, { uncompressedSize }) => total + uncompressedSize, 0) > MAX_CONTENT_BYTES;
    if (unusual) return 'format';
    if (!(await isSound(archive))) return 'damaged';

    const opf = await readEpubPackage(archive);
    await rewriteArchive(archive, temp, new Map([[opf.opfPath, Buffer.from(rewriteOpf(opf.opfXml, { elzevirId: uuid }), 'utf8')]]));
    if (!(await isFaithful(archive, opf, temp, uuid))) throw new Error('le fichier produit diffère de l’original');
  } catch (error) {
    await removeQuiet(temp);
    if (error instanceof EpubFormatError || error instanceof OpfError) return 'format';
    throw error;
  } finally {
    archive?.close();
  }

  try {
    const version = { hashMd5: await md5File(temp), partialMd5: await partialMd5File(temp), size: (await stat(temp)).size };
    await replaceEpub(ctx, book, temp, version, null, (commitFile) =>
      ctx.books.markFile(book.book_id, version, () => {
        ctx.books.endEpubWrite(book.book_id);
        commitFile();
      }),
    );
    return 'marked';
  } finally {
    await removeQuiet(temp);
  }
}
