import { createHash, randomUUID, type Hash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { partialMd5Handle } from '../epub/hash.js';
import type { EpubContext } from '../epub/types.js';
import { FORMATS } from '../formats.js';
import type { BookFields, BookRecord, BooksRepo, CbzOriginal, CbzOutcome, CbzWrite, FileVersion } from '../repos/books.js';
import { MAX_COMIC_INFO_BYTES, readRange } from './archive.js';
import { comicDetails, sameDetails, writeComicInfo, writeIdentity, type ComicDetails } from './comic-info.js';
import { buildEnding, readArchiveIndex, readExactly } from './ending.js';

async function writeAt(file: FileHandle, data: Buffer, start: number): Promise<void> {
  let written = 0;
  while (written < data.length) {
    const { bytesWritten } = await file.write(data, written, data.length - written, start + written);
    written += bytesWritten;
  }
}

/** Remplace tout ce qui suit `start`. Au retour, le résultat est sur le disque. */
async function replaceEnding(file: FileHandle, start: number, ending: Buffer): Promise<void> {
  await writeAt(file, ending, start);
  await file.truncate(start + ending.length);
  await file.sync();
}

/** MD5 en cours des `size` premiers octets, à poursuivre avec la suite voulue. */
async function hashStart(file: FileHandle, size: number): Promise<Hash> {
  const hash = createHash('md5');
  for await (const chunk of readRange(file, 0, size)) hash.update(chunk);
  return hash;
}

/**
 * Remet un fichier dans l'état d'avant une écriture interrompue. Rien n'est écrit si le résultat ne devait pas avoir
 * l'empreinte enregistrée (fichier remplacé entre-temps) : `false`, et la fin d'origine reste dans la base.
 */
async function undoWrite(books: BooksRepo, file: FileHandle, book: { book_id: number; file_hash_md5: string }, write: CbzWrite): Promise<boolean> {
  const { size } = await file.stat();
  if (size < write.start) return false;
  const hash = await hashStart(file, write.start);
  if (hash.update(write.ending).digest('hex') !== book.file_hash_md5) return false;
  await replaceEnding(file, write.start, write.ending);
  books.endCbzWrite(book.book_id);
  return true;
}

/** À appeler au démarrage, avant toute lecture : annule les écritures qu'un arrêt brutal a interrompues. */
export async function undoInterruptedWrites(books: BooksRepo, booksDir: string): Promise<{ restored: number; failed: number }> {
  const result = { restored: 0, failed: 0 };
  for (const write of books.listCbzWrites()) {
    try {
      const file = await open(path.join(booksDir, write.file_path), 'r+');
      try {
        if (!(await undoWrite(books, file, write, write))) throw new Error('le fichier ne correspond plus à son empreinte');
      } finally {
        await file.close();
      }
      result.restored += 1;
    } catch (error) {
      result.failed += 1;
      console.error(`[livres] Écriture interrompue non annulée pour « ${write.file_path} » :`, error);
    }
  }
  return result;
}

/** Pourquoi une archive reste telle quelle. */
export type CbzRefusal = 'archive' | 'comicInfo';

interface Plan {
  /** Début de l'index du fichier reçu. */
  start: number;
  /** Nouveau `ComicInfo.xml` ; `null` : le fichier reçu convient tel quel. */
  content: Buffer | null;
  /** Ce qui doit suivre le fichier reçu. */
  ending: Buffer;
}

/**
 * Suite à donner au fichier reçu pour qu'il porte cette fiche et l'identifiant du livre, ou raison de ne pas y toucher. `tag`
 * rend la suite unique. Un `ComicInfo.xml` illisible n'est remplacé que si la fiche a été corrigée ; il ne l'est pas pour
 * l'identifiant seul (`comicInfo`).
 */
async function planEnding(file: FileHandle, original: CbzOriginal, details: ComicDetails, uuid: string, tag?: string): Promise<Plan | CbzRefusal> {
  const index = await readArchiveIndex(file, original.size);
  if (!index) return 'archive';
  const { comicInfo } = index;
  const same = sameDetails(details, JSON.parse(original.details) as ComicDetails);
  const written = same ? null : writeComicInfo(comicInfo?.content ?? null, details);
  if (!written && comicInfo && !comicInfo.content) return 'comicInfo';
  const identified = writeIdentity(written ?? comicInfo?.content ?? null, uuid);
  if (!identified) return 'comicInfo';
  const content = tag ? Buffer.concat([identified, Buffer.from(`<!-- ${tag} -->\n`)]) : identified;
  const ending = content.length > MAX_COMIC_INFO_BYTES ? null : buildEnding(index, content);
  if (!ending || original.size + ending.length > FORMATS.cbz.maxBytes) return 'archive';
  return { start: index.start, content, ending };
}

type CbzFile = Pick<BookRecord, 'book_id' | 'file_path' | 'file_size' | 'file_hash_md5'>;

/**
 * Remplace la suite du fichier reçu. La fin actuelle est d'abord gardée dans la base ; elle est remise en place au moindre
 * échec, ou au démarrage suivant. `save` enregistre la nouvelle version, et appelle la fonction reçue avant de valider.
 */
async function writePlan<T>(
  books: BooksRepo,
  file: FileHandle,
  book: CbzFile,
  original: CbzOriginal,
  { start, content, ending }: Plan,
  hashMd5: string,
  save: (version: FileVersion, commitFile: () => void) => T,
): Promise<T> {
  const { book_id: bookId } = book;
  const previous = { start, ending: await readExactly(file, start, book.file_size - start) };
  books.beginCbzWrite(bookId, previous);
  try {
    await replaceEnding(file, original.size, ending);
    const size = original.size + ending.length;
    await checkResult(file, size, content);
    return save({ hashMd5, partialMd5: await partialMd5Handle(file), size }, () => books.endCbzWrite(bookId));
  } catch (error) {
    // Si cela échoue aussi, la fin d'origine reste dans la base : elle sert aux téléchargements d'ici le démarrage suivant.
    try {
      await replaceEnding(file, previous.start, previous.ending);
      books.endCbzWrite(bookId);
    } catch (failure) {
      console.error(`[livres] Écriture non annulée pour « ${book.file_path} », nouvel essai au prochain démarrage :`, failure);
    }
    throw error;
  }
}

/**
 * Correction d'un CBZ, sans le recopier : la suite qui porte la nouvelle fiche et l'identifiant du livre remplace celle de la
 * correction précédente, après le fichier reçu, dont aucun octet ne change. À appeler sous `serializeBook`.
 *
 * Une archive que l'on ne sait pas modifier sans risque reste telle quelle : la correction n'est faite que dans la base.
 */
export async function editCbz({ books, booksDir }: EpubContext, ownerId: number, book: BookRecord, fields: BookFields): Promise<BookRecord> {
  const { id, book_id: bookId } = book;
  const details = comicDetails(fields);
  if (book.details_in_file && sameDetails(details, comicDetails(book))) return books.updateFields(ownerId, id, fields);

  const original = books.findCbzOriginal(bookId) ?? { size: book.file_size, details: JSON.stringify(comicDetails(book)) };
  const outcome = (inFile: boolean): CbzOutcome => ({ original, in_file: inFile });
  const onlyInDatabase = (): BookRecord => books.updateFields(ownerId, id, fields, outcome(false));

  const file = await open(path.join(booksDir, book.file_path), 'r+');
  try {
    const interrupted = books.findCbzWrite(bookId);
    if (interrupted && !(await undoWrite(books, file, book, interrupted))) return onlyInDatabase();

    const uuid = books.uuidOf(bookId);
    let plan = await planEnding(file, original, details, uuid);
    // La fiche est de nouveau celle du fichier reçu, qui ne peut pas porter l'identifiant : il revient tel quel.
    if (plan === 'comicInfo') plan = await planOriginal(file, original);
    if (typeof plan === 'string') return onlyInDatabase();
    const start = await hashStart(file, original.size);
    // Fichier modifié hors d'Elzevir : ne pas aggraver.
    if (start.copy().digest('hex') !== books.findOriginalMd5(bookId)) return onlyInDatabase();

    let hashMd5 = start.copy().update(plan.ending).digest('hex');
    if (hashMd5 === book.file_hash_md5) return books.updateFields(ownerId, id, fields, outcome(true));
    if (books.isHashHidden(ownerId, bookId, hashMd5)) {
      plan = await planEnding(file, original, details, uuid, randomUUID());
      if (typeof plan === 'string') return onlyInDatabase();
      hashMd5 = start.copy().update(plan.ending).digest('hex');
    }
    const marked = plan.content !== null;
    return await writePlan(books, file, book, original, plan, hashMd5, (version, commitFile) =>
      books.updateWithNewHash(ownerId, id, fields, version, commitFile, { cbz: outcome(true), marked }),
    );
  } finally {
    await file.close();
  }
}

async function planOriginal(file: FileHandle, original: CbzOriginal): Promise<Plan | CbzRefusal> {
  const index = await readArchiveIndex(file, original.size);
  return index ? { start: index.start, content: null, ending: Buffer.alloc(0) } : 'archive';
}

/** Issue d'un marquage : `changed`, fichier modifié hors d'Elzevir. */
export type MarkOutcome = 'marked' | 'changed' | CbzRefusal;

/** Écrit l'identifiant dans un CBZ dont la fiche ne change pas. À appeler sous `serializeBook`. */
export async function markCbz({ books, booksDir }: EpubContext, book: CbzFile & BookFields & { details_in_file: boolean }): Promise<MarkOutcome> {
  // Déjà reconnu impossible à modifier, lors d'une correction.
  if (!book.details_in_file) return 'archive';
  const { book_id: bookId } = book;
  const details = comicDetails(book);
  const original = books.findCbzOriginal(bookId) ?? { size: book.file_size, details: JSON.stringify(details) };
  const file = await open(path.join(booksDir, book.file_path), 'r+');
  try {
    const interrupted = books.findCbzWrite(bookId);
    if (interrupted && !(await undoWrite(books, file, book, interrupted))) return 'changed';
    const whole = await hashStart(file, (await file.stat()).size);
    if (whole.digest('hex') !== book.file_hash_md5) return 'changed';

    const plan = await planEnding(file, original, details, books.uuidOf(bookId));
    if (typeof plan === 'string') return plan;
    const hashMd5 = (await hashStart(file, original.size)).update(plan.ending).digest('hex');
    await writePlan(books, file, book, original, plan, hashMd5, (version, commitFile) =>
      books.markFile(bookId, version, commitFile, { original, in_file: true }),
    );
    return 'marked';
  } finally {
    await file.close();
  }
}

/** Relit l'archive obtenue comme le ferait un lecteur ZIP, avant de la déclarer bonne. */
async function checkResult(file: FileHandle, size: number, content: Buffer | null): Promise<void> {
  if (!content) return;
  const index = await readArchiveIndex(file, size);
  if (!index?.comicInfo?.content?.equals(content)) throw new Error('Archive incorrecte après écriture.');
}
