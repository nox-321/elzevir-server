import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { CbzFormatError, detectFormat, inspectCbz } from '../cbz/archive.js';
import { readComicMetadata } from '../cbz/metadata.js';
import { FORMATS, type BookFormat, type ReadingDirection } from '../formats.js';
import { msg } from '../i18n/text.js';
import { atomicWriteFile, publishUnique, removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { buildFileBaseName } from '../lib/slug.js';
import type { AddedBook, NewBook } from '../repos/books.js';
import { rewriteArchive } from './archive.js';
import { extractCover, type ExtractedCover } from './cover.js';
import { md5File, partialMd5File } from './hash.js';
import { findInComment } from './identity.js';
import { planNormalization } from './normalize.js';
import { OpfError, parseOpf, rewriteOpf } from './opf.js';
import type { EpubContext, NormalizedBook, OpfEdits } from './types.js';
import { EpubFormatError, ZipArchive, readEpubPackage } from './unzip.js';

export interface IngestInput {
  ownerId: number;
  /** Fichier reçu (dans `DATA_DIR/tmp`), supprimé à la fin quelle que soit l'issue. */
  uploadPath: string;
  originalName: string;
  /** Envoyé par la liseuse : un livre que ce compte a supprimé est refusé. */
  fromDevice?: boolean;
  /** Avec `fromDevice` : l'utilisateur demande le retour d'un livre supprimé. */
  force?: boolean;
}

function fallbackTitle(originalName: string): string {
  return path.basename(originalName, path.extname(originalName)).replace(/[_]+/g, ' ').trim() || 'Sans titre';
}

interface Prepared {
  book: NormalizedBook;
  cover: ExtractedCover | null;
  /** Fichier à ranger dans `books/`. */
  file: string;
  readingDirection: ReadingDirection | null;
  /** Identifiant Elzevir déjà présent dans le fichier reçu. */
  foundUuid: string | null;
  /** EPUB : identifiant écrit dans le fichier, et empreinte qu'il aurait sans lui. */
  identity?: { uuid: string; unmarkedMd5: string };
}

/** Étapes 2 à 8 : vérification, lecture OPF, normalisation, réécriture de l'OPF, où s'ajoute l'identifiant Elzevir, puis de l'archive. */
async function prepareRewrite(uploadPath: string, destination: string, originalName: string): Promise<Prepared> {
  const archive = await ZipArchive.open(uploadPath);
  try {
    const pkg = await readEpubPackage(archive);
    const metadata = parseOpf(pkg.opfXml);
    const plan = planNormalization(metadata, fallbackTitle(originalName));
    const cover = await extractCover(archive, pkg.opfPath, metadata.coverHref);
    const rewrite = (edits: OpfEdits): Promise<void> =>
      rewriteArchive(archive, destination, new Map([[pkg.opfPath, Buffer.from(rewriteOpf(pkg.opfXml, edits), 'utf8')]]));
    // D'abord sans l'identifiant : c'est ainsi qu'est connu un livre importé, ou supprimé, avant qu'il existe.
    await rewrite(plan.edits);
    const unmarkedMd5 = await md5File(destination);
    const uuid = randomUUID();
    await rewrite({ ...plan.edits, elzevirId: uuid });
    return { book: plan.book, cover, file: destination, readingDirection: null, foundUuid: metadata.elzevirId ?? null, identity: { uuid, unmarkedMd5 } };
  } finally {
    archive.close();
  }
}

/** Un CBZ est vérifié, puis gardé tel quel : son empreinte, qui sert à la synchronisation, est celle du fichier reçu. */
async function prepareCbz(uploadPath: string, originalName: string): Promise<Prepared> {
  const { cover, comicInfo } = await inspectCbz(uploadPath);
  const handle = await open(uploadPath, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  const foundUuid = comicInfo && findInComment(comicInfo.toString('latin1'));
  return { ...readComicMetadata(comicInfo, originalName), cover, file: uploadPath, foundUuid };
}

/** Format du fichier reçu, d'après son contenu ; refuse celui qui dépasse la taille de son format. */
async function checkFormat({ uploadPath, originalName }: IngestInput): Promise<BookFormat> {
  const format = await detectFormat(uploadPath, originalName);
  const { maxBytes } = FORMATS[format];
  if ((await stat(uploadPath)).size > maxBytes) throw new HttpError(413, msg('upload.tooLarge', { max: maxBytes / (1024 * 1024) }));
  return format;
}

/**
 * Pipeline d'upload. Un fichier déjà connu du serveur (empreinte d'origine, courante ou ancienne) rejoint simplement la
 * bibliothèque du compte. Sinon : EPUB reçu → métadonnées normalisées → OPF réécrit → archive réécrite (mimetype en
 * tête, non compressé) → écriture atomique dans `books/` → MD5 complet et partiel du fichier final → transaction unique
 * (livre, hash, entrée de bibliothèque, couverture). Un CBZ suit le même chemin, sans aucune réécriture. En cas d'échec, plus aucun fichier ni ligne ne subsiste.
 *
 * Rien, dans le résultat, ne distingue les deux cas : ils diffèrent seulement par la durée.
 */
async function ingest(ctx: EpubContext, input: IngestInput, findFormat: (input: IngestInput) => Promise<BookFormat>): Promise<AddedBook> {
  const rewritten = path.join(ctx.tmpDir, `${randomUUID()}.epub`);
  const coverTemp = path.join(ctx.tmpDir, randomUUID());
  let publishedPath: string | null = null;
  try {
    const received = { hashMd5: await md5File(input.uploadPath), partialMd5: await partialMd5File(input.uploadPath) };
    const known = ctx.books.addKnown(input.ownerId, received, input.fromDevice, input.force);
    if (known) return known;

    const format = await findFormat(input);
    const { book, cover, file, readingDirection, foundUuid, identity } =
      format === 'cbz'
        ? await prepareCbz(input.uploadPath, input.originalName)
        : await prepareRewrite(input.uploadPath, rewritten, input.originalName);
    if (cover) await atomicWriteFile(coverTemp, cover.data);

    const baseName = buildFileBaseName({
      firstAuthorFileAs: book.authors[0]?.file_as ?? null,
      series: book.series,
      seriesIndex: book.seriesIndex,
      title: book.title,
    });
    const fileName = await publishUnique(file, ctx.booksDir, baseName, format);
    publishedPath = path.join(ctx.booksDir, fileName);

    const current =
      format === 'cbz' ? received : { hashMd5: await md5File(publishedPath), partialMd5: await partialMd5File(publishedPath) };
    const { size } = await stat(publishedPath);

    const newBook: NewBook = {
      title: book.title,
      sort_title: book.sortTitle,
      authors: book.authors,
      series: book.series,
      series_index: book.seriesIndex,
      language: book.language,
      isbn: book.isbn,
      publisher: book.publisher,
      published_date: book.publishedDate,
      description: book.description,
      tags: book.tags,
      format,
      reading_direction: readingDirection,
      file_path: fileName,
      file_hash_md5: current.hashMd5,
      partial_md5: current.partialMd5,
      file_size: size,
      received,
      found_uuid: foundUuid,
      ...(identity ? { uuid: identity.uuid, unmarked_md5: identity.unmarkedMd5 } : {}),
      cover: cover && {
        extension: cover.extension,
        commitFile: (coverName) => renameSync(coverTemp, path.join(ctx.coversDir, coverName)),
      },
    };
    const added = ctx.books.createWithHash(input.ownerId, newBook, input.fromDevice, input.force);
    // Contenu connu sous une autre forme, ou enregistré entre-temps : le livre garde son fichier, celui-ci est de trop.
    if (added.file_path === fileName) publishedPath = null;
    return added;
  } catch (error) {
    if (error instanceof EpubFormatError || error instanceof OpfError) throw new HttpError(422, msg('epub.invalid', { reason: error.text }));
    if (error instanceof CbzFormatError) throw new HttpError(422, msg('cbz.invalid', { reason: error.text }));
    throw error;
  } finally {
    if (publishedPath) await removeQuiet(publishedPath);
    await removeQuiet(coverTemp);
    await removeQuiet(rewritten);
    await removeQuiet(input.uploadPath);
  }
}

/** Ajoute un livre reçu, EPUB ou CBZ, reconnu à son contenu. */
export function ingestBook(ctx: EpubContext, input: IngestInput): Promise<AddedBook> {
  return ingest(ctx, input, checkFormat);
}

/** Ajoute un fichier dont on sait que c'est un EPUB. */
export function ingestEpub(ctx: EpubContext, input: IngestInput): Promise<AddedBook> {
  return ingest(ctx, input, async () => 'epub');
}
