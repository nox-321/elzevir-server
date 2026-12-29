import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { editCbz } from '../cbz/edit.js';
import { msg } from '../i18n/text.js';
import { removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import type { BookFields, BookRecord } from '../repos/books.js';
import { rewriteArchive, tagArchive } from './archive.js';
import { md5File, partialMd5File } from './hash.js';
import { computeSortTitle } from './normalize.js';
import { OpfError, readOpfForEdit, rewriteOpf } from './opf.js';
import { learnTags } from './read-tags.js';
import { replaceEpub, settleEpubWrite } from './replace.js';
import type { Author, EpubContext, OpfEdits } from './types.js';
import { EpubFormatError, ZipArchive, readEpubPackage } from './unzip.js';

/** Modification partielle d'une fiche ; une clé absente laisse la valeur actuelle. */
export interface BookPatch {
  title?: string;
  authors?: Author[];
  series?: string | null;
  series_index?: number | null;
  language?: string | null;
  isbn?: string | null;
  publisher?: string | null;
  published_date?: string | null;
  description?: string | null;
  tags?: string[];
}

const queues = new Map<number, Promise<void>>();

/** Sérialise les écritures sur les fichiers d'un même livre (EPUB et couverture), quel que soit le compte qui écrit. */
export async function serializeBook<T>(book: Pick<BookRecord, 'book_id'>, task: () => Promise<T>): Promise<T> {
  const key = book.book_id;
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, tail);
  try {
    return await run;
  } finally {
    if (queues.get(key) === tail) queues.delete(key);
  }
}

function mergeFields(book: BookRecord, patch: BookPatch): BookFields {
  const title = patch.title ?? book.title;
  const language = patch.language !== undefined ? patch.language : book.language;
  const series = patch.series !== undefined ? patch.series : book.series;
  const seriesIndex = series === null ? null : patch.series_index !== undefined ? patch.series_index : book.series_index;
  return {
    title,
    sort_title: patch.title !== undefined || patch.language !== undefined ? computeSortTitle(title, language) : book.sort_title,
    authors: patch.authors ?? book.authors,
    series,
    series_index: seriesIndex,
    language,
    isbn: patch.isbn !== undefined ? patch.isbn : book.isbn,
    publisher: patch.publisher !== undefined ? patch.publisher : book.publisher,
    published_date: patch.published_date !== undefined ? patch.published_date : book.published_date,
    description: patch.description !== undefined ? patch.description : book.description,
    tags: patch.tags ?? book.tags ?? null,
  };
}

function buildEdits(patch: BookPatch, fields: BookFields): OpfEdits {
  const edits: OpfEdits = {};
  if (patch.title !== undefined) edits.title = fields.title;
  if (patch.authors !== undefined) edits.authors = fields.authors;
  if (patch.language !== undefined) edits.language = fields.language;
  if (patch.isbn !== undefined) edits.isbn = fields.isbn;
  if (patch.publisher !== undefined) edits.publisher = fields.publisher;
  if (patch.published_date !== undefined) edits.publishedDate = fields.published_date;
  if (patch.description !== undefined) edits.description = fields.description;
  if (patch.tags !== undefined) edits.tags = patch.tags;
  if (patch.series !== undefined || patch.series_index !== undefined) {
    edits.series = fields.series === null ? null : { name: fields.series, index: fields.series_index };
  }
  return edits;
}

/**
 * Édition des métadonnées : réécrit l'OPF du fichier courant, produit une nouvelle archive, calcule le nouveau MD5,
 * puis — dans une seule transaction — met à jour la fiche, passe l'ancien hash en alias (`is_current = 0`) et enregistre
 * le nouveau, ou rend courant celui d'une ancienne version si l'on y revient. Le nom du fichier sur disque ne change pas ; le remplacement du fichier (rename atomique) a lieu juste
 * avant le COMMIT (`replaceEpub`). `change` peut être calculé d'après la fiche, relue juste avant. Le fichier réécrit reçoit aussi l'identifiant Elzevir du livre. Un CBZ, trop gros pour être recopié, est prolongé sur place (`editCbz`). Fiche et fichier sont communs : la correction vaut pour tous les comptes qui voient le livre.
 */
export async function editBook(ctx: EpubContext, ownerId: number, id: number, change: BookPatch | ((book: BookRecord) => BookPatch)): Promise<BookRecord> {
  const findBook = (): BookRecord => ctx.books.requireEditable(ownerId, id);
  return serializeBook(findBook(), async () => {
    // Relu : la correction d'un autre compte a pu passer avant.
    await settleEpubWrite(ctx, findBook().book_id);
    // Un fichier illisible est refusé plus bas ; ses étiquettes restent alors inconnues.
    await learnTags(ctx, findBook().book_id).catch(() => undefined);
    const book = findBook();
    const patch = typeof change === 'function' ? change(book) : change;
    const fields = mergeFields(book, patch);
    if (book.format === 'cbz') return editCbz(ctx, ownerId, book, fields);
    const edits = buildEdits(patch, fields);
    const bookFile = path.join(ctx.booksDir, book.file_path);
    const temp = path.join(ctx.tmpDir, `${randomUUID()}.epub`);

    try {
      const archive = await ZipArchive.open(bookFile);
      let changed: boolean;
      try {
        const pkg = await readEpubPackage(archive);
        const opf = readOpfForEdit(pkg.opfXml, edits);
        changed = opf.changed;
        if (changed) {
          const xml = rewriteOpf(pkg.opfXml, { ...edits, elzevirId: ctx.books.uuidOf(book.book_id) });
          await rewriteArchive(archive, temp, new Map([[pkg.opfPath, Buffer.from(xml, 'utf8')]]));
        }
      } finally {
        archive.close();
      }
      if (!changed) return ctx.books.updateFields(ownerId, id, fields);

      let hashMd5 = await md5File(temp);
      if (hashMd5 === book.file_hash_md5) return ctx.books.updateFields(ownerId, id, fields);
      if (ctx.books.isHashHidden(ownerId, book.book_id, hashMd5)) {
        await tagArchive(temp, randomUUID());
        hashMd5 = await md5File(temp);
      }
      const partialMd5 = await partialMd5File(temp);
      const { size } = await stat(temp);
      const version = { hashMd5, partialMd5, size };
      return await replaceEpub(ctx, book, temp, version, fields, (commitFile) =>
        ctx.books.updateWithNewHash(
          ownerId,
          id,
          fields,
          version,
          () => {
            ctx.books.endEpubWrite(book.book_id);
            commitFile();
          },
          { marked: true },
        ),
      );
    } catch (error) {
      if (error instanceof EpubFormatError || error instanceof OpfError) throw new HttpError(422, msg('epub.invalid', { reason: error.text }));
      throw error;
    } finally {
      await removeQuiet(temp);
    }
  });
}
