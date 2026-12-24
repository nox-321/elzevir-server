import { open as openFile, type FileHandle } from 'node:fs/promises';
import { Readable } from 'node:stream';
import yauzl from 'yauzl';
import { sniffImageExtension, type ExtractedCover } from '../epub/cover.js';
import { formatFromName, type BookFormat } from '../formats.js';
import type { PlainKey } from '../i18n/messages.js';
import { LocalizedError, msg, type LocalizedText } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';

/** Archive qui n'est pas une bande dessinée acceptable (texte destiné à l'utilisateur). */
export class CbzFormatError extends LocalizedError {
  constructor(text: PlainKey | LocalizedText) {
    super(text);
    this.name = 'CbzFormatError';
  }
}

const MEBIBYTE = 1024 * 1024;
export const MAX_ENTRIES = 5_000;
/** Liste des fichiers, noms et commentaires compris : elle seule est gardée en mémoire. */
export const MAX_LISTING_BYTES = 2 * MEBIBYTE;
const MAX_NAME_BYTES = 1024;
const MAX_UNPACKED_BYTES = 1024 * MEBIBYTE;
const MAX_ENTRY_BYTES = 100 * MEBIBYTE;
const MAX_COVER_BYTES = 20 * MEBIBYTE;
export const MAX_COMIC_INFO_BYTES = MEBIBYTE / 2;
/** Assez pour reconnaître chacune des images acceptées. */
export const SIGNATURE_BYTES = 12;

/** Taille des blocs lus dans un gros fichier. */
const READ_BYTES = 256 * 1024;

const IMAGE_NAME = /\.(jpe?g|png|webp|gif)$/i;
const EPUB_MARKERS = new Set(['mimetype', 'META-INF/container.xml']);

export interface CbzContent {
  /** Première page, `null` si elle est trop volumineuse pour servir de couverture. */
  cover: ExtractedCover | null;
  /** `ComicInfo.xml`, `null` s'il est absent ou démesuré. */
  comicInfo: Buffer | null;
}

export function openZip(filePath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false, validateEntrySizes: true, decodeStrings: false }, (error, zip) => {
      if (error || !zip) reject(new CbzFormatError(msg('epub.unreadableZip', { detail: error?.message ?? msg('epub.unknownError') })));
      else resolve(zip);
    });
  });
}

/**
 * Octets d'un fichier déjà ouvert, de `start` à `end` exclu. Remplace `createReadStream`, qui ferme le fichier avec le flux
 * même quand on lui demande de n'en rien faire. Échoue si le fichier est plus court.
 */
export async function* readRange(file: FileHandle, start: number, end: number): AsyncGenerator<Buffer> {
  for (let position = start; position < end; ) {
    const buffer = Buffer.allocUnsafe(Math.min(READ_BYTES, end - position));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) throw new Error('unexpected EOF');
    position += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

class RegionReader extends yauzl.RandomAccessReader {
  constructor(private readonly file: FileHandle) {
    super();
  }

  override _readStreamForRange(start: number, end: number): Readable {
    return Readable.from(readRange(this.file, start, end), { objectMode: false });
  }

  /** L'implémentation d'origine ouvre un flux pour chaque petit bloc. */
  override read(buffer: Buffer, offset: number, length: number, position: number, callback: (error: Error | null) => void): void {
    this.file.read(buffer, offset, length, position).then(
      ({ bytesRead }) => callback(bytesRead < length ? new Error('unexpected EOF') : null),
      (error: unknown) => callback(error as Error),
    );
  }
}

/** Ouvre comme une archive les `size` premiers octets d'un fichier, qui reste à fermer par l'appelant. */
export function openZipRegion(file: FileHandle, size: number): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    const options = { lazyEntries: true, autoClose: false, validateEntrySizes: true, decodeStrings: false };
    yauzl.fromRandomAccessReader(new RegionReader(file), size, options, (error, zip) => {
      if (error || !zip) reject(new CbzFormatError(msg('epub.unreadableZip', { detail: error?.message ?? msg('epub.unknownError') })));
      else resolve(zip);
    });
  });
}

/** Présente dans yauzl 3, absente de ses types. */
const { getFileNameLowLevel } = yauzl as unknown as {
  getFileNameLowLevel: (flags: number, name: Buffer, extraFields: yauzl.Entry['extraFields'], strict: boolean) => string;
};

/**
 * Nom d'une entrée, chemins absolus ou qui remontent (`..`) refusés. Décodé ici plutôt que par yauzl, qui décode aussi les
 * commentaires : 2 Mo de commentaires lui coûtent des dizaines de Mo de mémoire.
 */
function decodeName(entry: yauzl.Entry): string {
  if (entry.fileNameLength > MAX_NAME_BYTES) throw new CbzFormatError('cbz.listingTooLarge');
  const raw = entry.fileName as unknown as Buffer;
  const name = getFileNameLowLevel(entry.generalPurposeBitFlag, raw, entry.extraFields, false);
  if (yauzl.validateFileName(name) !== null) throw new CbzFormatError('cbz.unsafePath');
  return name;
}

/** Parcourt les entrées une à une, sans les garder. `visit` rend `false` pour s'arrêter. */
export function visitEntries(zip: yauzl.ZipFile, visit: (entry: yauzl.Entry) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    zip.on('error', (error: Error) => reject(new CbzFormatError(msg('epub.corruptZip', { detail: error.message }))));
    zip.on('end', () => resolve());
    zip.on('entry', (entry: yauzl.Entry) => {
      try {
        entry.fileName = decodeName(entry);
        if (visit(entry)) zip.readEntry();
        else resolve();
      } catch (error) {
        reject(error as Error);
      }
    });
    zip.readEntry();
  });
}

/**
 * La liste des fichiers ferme l'archive : à l'ouverture, le curseur est à son début, et tout ce qui le suit lui appartient.
 * Mesuré avant d'en lire une entrée, sans se fier à la taille annoncée.
 */
export function isListingTooLarge(zip: yauzl.ZipFile): boolean {
  return zip.fileSize - Number(zip.readEntryCursor) > MAX_LISTING_BYTES;
}

/**
 * Format réel d'un fichier reçu, d'après son contenu. Dans le doute, celui que son nom annonce : son import dira ce qui ne
 * va pas. Un CBR, même renommé, est refusé ici.
 */
export async function detectFormat(filePath: string, originalName: string): Promise<BookFormat> {
  const named = formatFromName(originalName) ?? 'epub';
  const header = Buffer.alloc(4);
  const handle = await openFile(filePath, 'r');
  try {
    await handle.read(header, 0, header.length, 0);
  } finally {
    await handle.close();
  }
  if (header.toString('latin1') === 'Rar!') throw new HttpError(415, 'upload.cbr');
  if (header.toString('latin1') !== 'PK\x03\x04') {
    if (named === 'cbz') throw new CbzFormatError('cbz.notZip');
    return named;
  }

  let format: BookFormat = named;
  let zip: yauzl.ZipFile | undefined;
  try {
    zip = await openZip(filePath);
    if (isListingTooLarge(zip)) return named;
    await visitEntries(zip, (entry) => {
      if (EPUB_MARKERS.has(entry.fileName)) {
        format = 'epub';
        return false;
      }
      if (IMAGE_NAME.test(entry.fileName)) format = 'cbz';
      return true;
    });
    return format;
  } catch (error) {
    if (error instanceof CbzFormatError) return named;
    throw error;
  } finally {
    zip?.close();
  }
}

/** Nom d'une entrée, raccourci pour un message. */
function shortName(entry: yauzl.Entry): string {
  return entry.fileName.length > 120 ? `${entry.fileName.slice(0, 120)}…` : entry.fileName;
}

/** Liste les fichiers en refusant, avant d'en lire un seul, ce qu'une bande dessinée ne contient jamais. */
export async function listFiles(zip: yauzl.ZipFile): Promise<yauzl.Entry[]> {
  if (zip.entryCount > MAX_ENTRIES) throw new CbzFormatError('epub.tooManyFiles');
  if (isListingTooLarge(zip)) throw new CbzFormatError('cbz.listingTooLarge');
  const files: yauzl.Entry[] = [];
  let count = 0;
  let packed = 0;
  let unpacked = 0;
  await visitEntries(zip, (entry) => {
    count += 1;
    packed += entry.compressedSize;
    unpacked += entry.uncompressedSize;
    if (count > MAX_ENTRIES) throw new CbzFormatError('epub.tooManyFiles');
    if (entry.isEncrypted()) throw new CbzFormatError(msg('epub.entryEncrypted', { name: shortName(entry) }));
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
      throw new CbzFormatError(msg('epub.entryCompression', { name: shortName(entry), method: entry.compressionMethod }));
    }
    if (entry.uncompressedSize > MAX_ENTRY_BYTES) throw new CbzFormatError(msg('epub.entryTooLarge', { name: shortName(entry) }));
    // Des entrées qui se recouvrent feraient lire plusieurs fois les mêmes octets.
    if (unpacked > MAX_UNPACKED_BYTES || packed > zip.fileSize) throw new CbzFormatError('cbz.unpackedTooLarge');
    if (!entry.fileName.endsWith('/')) files.push(entry);
    return true;
  });
  return files;
}

export async function* readEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): AsyncGenerator<Buffer> {
  try {
    const stream = await new Promise<Readable>((resolve, reject) => {
      zip.openReadStream(entry, (error, opened) => (error ? reject(error) : resolve(opened)));
    });
    // yauzl arrête la lecture dès que l'entrée dépasse la taille qu'elle annonce.
    for await (const chunk of stream) yield chunk as Buffer;
  } catch (error) {
    throw new CbzFormatError(msg('epub.entryUnreadable', { name: shortName(entry), detail: (error as Error).message }));
  }
}

/**
 * Premiers octets d'une entrée. Compressée, elle est décompressée en flux jusqu'au bout, sans être gardée : c'est le seul
 * moyen de vérifier la taille annoncée.
 */
async function readSignature(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  let start = Buffer.alloc(0);
  for await (const chunk of readEntry(zip, entry)) {
    if (start.length < SIGNATURE_BYTES) start = Buffer.concat([start, chunk.subarray(0, SIGNATURE_BYTES - start.length)]);
    if (entry.compressionMethod === 0 && start.length === SIGNATURE_BYTES) break;
  }
  return start;
}

/** Contenu d'une entrée, `null` au-delà de `maxBytes`. */
export async function readWhole(zip: yauzl.ZipFile, entry: yauzl.Entry, maxBytes: number): Promise<Buffer | null> {
  if (entry.uncompressedSize > maxBytes) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of readEntry(zip, entry)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const naturalOrder = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

/** Ordre des pages : dossier par dossier, `2` avant `10`. */
export function comparePages(a: string, b: string): number {
  const left = a.split('/');
  const right = b.split('/');
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const order = naturalOrder.compare(left[i] ?? '', right[i] ?? '');
    if (order !== 0) return order;
  }
  return left.length - right.length || (a < b ? -1 : a > b ? 1 : 0);
}

/** Fichiers laissés par macOS et Windows. */
function isSystemFile(name: string): boolean {
  return /(^|\/)(__MACOSX\/|\.[^/]*$|(thumbs\.db|desktop\.ini)$)/i.test(name);
}

/** Vrai pour une image, fichiers système exclus. */
export function isPageName(name: string): boolean {
  return IMAGE_NAME.test(name) && !isSystemFile(name);
}

/** Vrai si `name` est un `ComicInfo.xml` à préférer à `current` : le plus proche de la racine l'emporte. */
export function isBetterComicInfo(name: string, current: string | undefined): boolean {
  return /(^|\/)ComicInfo\.xml$/i.test(name) && !isSystemFile(name) && (current === undefined || name.length < current.length);
}

/**
 * Vérifie une bande dessinée et en tire la couverture et `ComicInfo.xml`. L'archive est lue en flux : la mémoire employée
 * dépend de la liste des fichiers et de la couverture, toutes deux bornées, jamais de la taille du fichier.
 */
export async function inspectCbz(filePath: string): Promise<CbzContent> {
  const zip = await openZip(filePath);
  try {
    const files = await listFiles(zip);
    const pages: yauzl.Entry[] = [];
    let others = 0;
    let comicInfo: yauzl.Entry | undefined;
    for (const entry of files) {
      const named = isPageName(entry.fileName);
      const isPage = (named || entry.compressionMethod !== 0) && sniffImageExtension(await readSignature(zip, entry)) !== null && named;
      if (isPage) pages.push(entry);
      else if (/(^|\/)ComicInfo\.xml$/i.test(entry.fileName) && !isSystemFile(entry.fileName)) {
        if (isBetterComicInfo(entry.fileName, comicInfo?.fileName)) comicInfo = entry;
      } else if (!isSystemFile(entry.fileName)) others += 1;
    }
    if (pages.length === 0) throw new CbzFormatError('cbz.noPage');
    // Quelques fichiers joints (texte, liste de lecture) sont courants ; au-delà, ce n'est pas une bande dessinée.
    if (others > pages.length) throw new CbzFormatError('cbz.notComic');

    const first = pages.reduce((best, page) => (comparePages(page.fileName, best.fileName) < 0 ? page : best));
    const data = await readWhole(zip, first, MAX_COVER_BYTES);
    const extension = data && sniffImageExtension(data);
    return {
      cover: data && extension ? { data, extension } : null,
      comicInfo: comicInfo ? await readWhole(zip, comicInfo, MAX_COMIC_INFO_BYTES) : null,
    };
  } finally {
    zip.close();
  }
}
