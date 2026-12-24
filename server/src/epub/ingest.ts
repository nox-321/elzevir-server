import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { msg } from '../i18n/text.js';
import { atomicWriteFile, publishUnique, removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { buildFileBaseName } from '../lib/slug.js';
import type { AddedBook, NewBook } from '../repos/books.js';
import { rewriteArchive } from './archive.js';
import { extractCover, type ExtractedCover } from './cover.js';
import { md5File, partialMd5File } from './hash.js';
import { planNormalization, type NormalizationPlan } from './normalize.js';
import { OpfError, parseOpf, rewriteOpf } from './opf.js';
import type { EpubContext } from './types.js';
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
  plan: NormalizationPlan;
  cover: ExtractedCover | null;
}

/** Étapes 2 à 8 : vérification, lecture OPF, normalisation, réécriture de l'OPF puis de l'archive. */
async function prepareRewrite(uploadPath: string, destination: string, originalName: string): Promise<Prepared> {
  const archive = await ZipArchive.open(uploadPath);
  try {
    const pkg = await readEpubPackage(archive);
    const metadata = parseOpf(pkg.opfXml);
    const plan = planNormalization(metadata, fallbackTitle(originalName));
    const rewrittenOpf = rewriteOpf(pkg.opfXml, plan.edits);
    const cover = await extractCover(archive, pkg.opfPath, metadata.coverHref);
    await rewriteArchive(archive, destination, new Map([[pkg.opfPath, Buffer.from(rewrittenOpf, 'utf8')]]));
    return { plan, cover };
  } finally {
    archive.close();
  }
}

/**
 * Pipeline d'upload. Un fichier déjà connu du serveur (empreinte d'origine, courante ou ancienne) rejoint simplement la
 * bibliothèque du compte. Sinon : EPUB reçu → métadonnées normalisées → OPF réécrit → archive réécrite (mimetype en
 * tête, non compressé) → écriture atomique dans `books/` → MD5 complet et partiel du fichier final → transaction unique
 * (livre, hash, entrée de bibliothèque, couverture). En cas d'échec, plus aucun fichier ni ligne ne subsiste.
 *
 * Rien, dans le résultat, ne distingue les deux cas : ils diffèrent seulement par la durée.
 */
export async function ingestEpub(ctx: EpubContext, input: IngestInput): Promise<AddedBook> {
  const rewritten = path.join(ctx.tmpDir, `${randomUUID()}.epub`);
  const coverTemp = path.join(ctx.tmpDir, randomUUID());
  let publishedPath: string | null = null;
  try {
    const received = { hashMd5: await md5File(input.uploadPath), partialMd5: await partialMd5File(input.uploadPath) };
    const known = ctx.books.addKnown(input.ownerId, received, input.fromDevice, input.force);
    if (known) return known;

    const { plan, cover } = await prepareRewrite(input.uploadPath, rewritten, input.originalName);
    const book = plan.book;
    if (cover) await atomicWriteFile(coverTemp, cover.data);

    const baseName = buildFileBaseName({
      firstAuthorFileAs: book.authors[0]?.file_as ?? null,
      series: book.series,
      seriesIndex: book.seriesIndex,
      title: book.title,
    });
    const fileName = await publishUnique(rewritten, ctx.booksDir, baseName, 'epub');
    publishedPath = path.join(ctx.booksDir, fileName);

    const hash = await md5File(publishedPath);
    const partialMd5 = await partialMd5File(publishedPath);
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
      file_path: fileName,
      file_hash_md5: hash,
      partial_md5: partialMd5,
      file_size: size,
      received,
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
    throw error;
  } finally {
    if (publishedPath) await removeQuiet(publishedPath);
    await removeQuiet(coverTemp);
    await removeQuiet(rewritten);
    await removeQuiet(input.uploadPath);
  }
}
