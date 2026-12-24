import type { FileHandle } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { CbzFormatError, MAX_COMIC_INFO_BYTES, MAX_LISTING_BYTES, isBetterComicInfo, openZipRegion, readWhole, visitEntries } from './archive.js';
import type yauzl from 'yauzl';

const LOCAL_FILE_SIGNATURE = 0x04034b50;
const INDEX_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const INDEX_HEADER_BYTES = 46;
const END_BYTES = 22;
const MAX_ENTRIES = 0xffff;
const MAX_ZIP32 = 0xffffffff;
const FLAG_UTF8_NAMES = 0x0800;
const VERSION = 20;
/** Date fixe (1er janvier 1980) : la même fiche donne toujours les mêmes octets, donc la même empreinte. */
const FIXED_DATE = 0x0021;

/** Index d'une archive que l'on sait prolonger sans risque. */
export interface ArchiveIndex {
  /** Début de l'index dans le fichier. */
  start: number;
  /** Taille de l'archive : la suite du fichier, s'il y en a une, a été ajoutée par Elzevir. */
  size: number;
  /** Enregistrements de l'index, un par entrée, tels quels. */
  records: Buffer[];
  comicInfo: { name: string; position: number; content: Buffer | null } | null;
}

export async function readExactly(file: FileHandle, start: number, length: number): Promise<Buffer> {
  const data = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(data, filled, length - filled, start + filled);
    if (bytesRead === 0) throw new Error('Fichier plus court que prévu.');
    filled += bytesRead;
  }
  return data;
}

/** Découpe l'index ; `null` s'il ne se termine pas exactement où il le devrait, ou s'il dépend de champs ZIP64. */
function splitIndex(index: Buffer, count: number): Buffer[] | null {
  const records: Buffer[] = [];
  let position = 0;
  while (position < index.length) {
    if (index.length - position < INDEX_HEADER_BYTES || index.readUInt32LE(position) !== INDEX_SIGNATURE) return null;
    const sizes = [index.readUInt32LE(position + 20), index.readUInt32LE(position + 24), index.readUInt32LE(position + 42)];
    if (sizes.includes(MAX_ZIP32) || index.readUInt16LE(position + 34) !== 0) return null;
    const length =
      INDEX_HEADER_BYTES + index.readUInt16LE(position + 28) + index.readUInt16LE(position + 30) + index.readUInt16LE(position + 32);
    if (position + length > index.length) return null;
    records.push(index.subarray(position, position + length));
    position += length;
  }
  return records.length === count ? records : null;
}

/**
 * Lit l'index des `size` premiers octets du fichier. `null` si l'archive sort de l'ordinaire : ZIP64, plusieurs volumes,
 * commentaire, données avant le début ou après l'index. L'ajouter à la suite pourrait alors la rendre illisible.
 */
export async function readArchiveIndex(file: FileHandle, size: number): Promise<ArchiveIndex | null> {
  if (size < END_BYTES) return null;
  const end = await readExactly(file, size - END_BYTES, END_BYTES);
  const count = end.readUInt16LE(10);
  const length = end.readUInt32LE(12);
  const start = end.readUInt32LE(16);
  const plain =
    end.readUInt32LE(0) === END_SIGNATURE &&
    end.readUInt32LE(4) === 0 &&
    end.readUInt16LE(8) === count &&
    end.readUInt16LE(20) === 0 &&
    count < MAX_ENTRIES &&
    length <= MAX_LISTING_BYTES &&
    start + length === size - END_BYTES;
  const records = plain ? splitIndex(await readExactly(file, start, length), count) : null;
  if (!records) return null;

  const zip = await openZipRegion(file, size).catch(() => null);
  if (!zip) return null;
  try {
    let position = -1;
    let found: { entry: yauzl.Entry; position: number } | undefined;
    await visitEntries(zip, (entry) => {
      position += 1;
      if (isBetterComicInfo(entry.fileName, found?.entry.fileName)) found = { entry, position };
      return true;
    });
    if (!found) return { start, size, records, comicInfo: null };
    const content = await readWhole(zip, found.entry, MAX_COMIC_INFO_BYTES).catch(() => null);
    return { start, size, records, comicInfo: { name: found.entry.fileName, position: found.position, content } };
  } catch (error) {
    if (error instanceof CbzFormatError) return null;
    throw error;
  } finally {
    zip.close();
  }
}

/**
 * Suite à ajouter après l'archive : le nouveau `ComicInfo.xml`, puis un index complet qui le désigne à la place de l'ancien.
 * Rien de ce qui précède ne change ; l'ancien index et l'ancien `ComicInfo.xml` restent dans le fichier, ignorés des lecteurs.
 * Le contenu n'est pas compressé : le résultat ne dépend ainsi d'aucune version de zlib.
 */
export function buildEnding({ size, records, comicInfo }: ArchiveIndex, content: Buffer): Buffer | null {
  const name = Buffer.from(comicInfo?.name ?? 'ComicInfo.xml', 'utf8');
  // Champs communs aux deux en-têtes, de « version nécessaire » à « longueur des champs supplémentaires ».
  const common = Buffer.alloc(26);
  common.writeUInt16LE(VERSION, 0);
  common.writeUInt16LE(FLAG_UTF8_NAMES, 2);
  common.writeUInt16LE(FIXED_DATE, 8);
  common.writeUInt32LE(crc32(content), 10);
  common.writeUInt32LE(content.length, 14);
  common.writeUInt32LE(content.length, 18);
  common.writeUInt16LE(name.length, 22);

  const local = Buffer.alloc(4);
  local.writeUInt32LE(LOCAL_FILE_SIGNATURE, 0);
  const entry = Buffer.concat([local, common, name, content]);

  const head = Buffer.alloc(6);
  head.writeUInt32LE(INDEX_SIGNATURE, 0);
  head.writeUInt16LE(VERSION, 4);
  const place = Buffer.alloc(14);
  place.writeUInt32LE(size, 10);
  const record = Buffer.concat([head, common, place, name]);

  const next = [...records];
  if (comicInfo) next[comicInfo.position] = record;
  else next.push(record);
  const index = Buffer.concat(next);
  if (next.length >= MAX_ENTRIES || size + entry.length + index.length >= MAX_ZIP32) return null;

  const end = Buffer.alloc(END_BYTES);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(next.length, 8);
  end.writeUInt16LE(next.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(size + entry.length, 16);
  return Buffer.concat([entry, index, end]);
}
