import { open } from 'node:fs/promises';
import { crc32, deflateRawSync } from 'node:zlib';
import { msg } from '../i18n/text.js';
import { EpubFormatError, type ZipArchive, type ZipEntry } from './unzip.js';

const LOCAL_FILE_SIGNATURE = 0x04034b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const FLAG_UTF8_NAMES = 0x0800;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const VERSION_NEEDED = 20;
const MAX_ZIP32 = 0xffffffff;
const MAX_ENTRIES = 0xffff;
/** Taille maximale d'une entrée « stockée » que l'on accepte de compresser en mémoire. */
const MAX_DEFLATE_IN_MEMORY = 16 * 1024 * 1024;
/** Formats déjà compressés : recopiés tels quels, jamais recompressés. */
const ALREADY_COMPRESSED = /\.(jpe?g|png|gif|webp|avif|jp2|woff2?)$/i;
const MIMETYPE_ENTRY = 'mimetype';
const MIMETYPE_CONTENT = Buffer.from('application/epub+zip', 'ascii');

interface CentralRecord {
  name: Buffer;
  method: number;
  time: number;
  date: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
  isDirectory: boolean;
}

class SequentialWriter {
  offset = 0;

  private constructor(private readonly handle: Awaited<ReturnType<typeof open>>) {}

  static async create(filePath: string): Promise<SequentialWriter> {
    return new SequentialWriter(await open(filePath, 'w'));
  }

  async write(data: Buffer): Promise<void> {
    let written = 0;
    while (written < data.length) {
      const { bytesWritten } = await this.handle.write(data, written, data.length - written, null);
      written += bytesWritten;
    }
    this.offset += data.length;
  }

  async finish(): Promise<void> {
    await this.handle.sync();
    await this.handle.close();
  }

  async abort(): Promise<void> {
    await this.handle.close().catch(() => undefined);
  }
}

function localHeader(record: CentralRecord): Buffer {
  const header = Buffer.alloc(30 + record.name.length);
  header.writeUInt32LE(LOCAL_FILE_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  header.writeUInt16LE(FLAG_UTF8_NAMES, 6);
  header.writeUInt16LE(record.method, 8);
  header.writeUInt16LE(record.time, 10);
  header.writeUInt16LE(record.date, 12);
  header.writeUInt32LE(record.crc, 14);
  header.writeUInt32LE(record.compressedSize, 18);
  header.writeUInt32LE(record.uncompressedSize, 22);
  header.writeUInt16LE(record.name.length, 26);
  header.writeUInt16LE(0, 28);
  record.name.copy(header, 30);
  return header;
}

function centralHeader(record: CentralRecord): Buffer {
  const header = Buffer.alloc(46 + record.name.length);
  header.writeUInt32LE(CENTRAL_DIRECTORY_SIGNATURE, 0);
  header.writeUInt16LE(VERSION_NEEDED, 4);
  header.writeUInt16LE(VERSION_NEEDED, 6);
  header.writeUInt16LE(FLAG_UTF8_NAMES, 8);
  header.writeUInt16LE(record.method, 10);
  header.writeUInt16LE(record.time, 12);
  header.writeUInt16LE(record.date, 14);
  header.writeUInt32LE(record.crc, 16);
  header.writeUInt32LE(record.compressedSize, 20);
  header.writeUInt32LE(record.uncompressedSize, 24);
  header.writeUInt16LE(record.name.length, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE(record.isDirectory ? 0x10 : 0, 38);
  header.writeUInt32LE(record.offset, 42);
  record.name.copy(header, 46);
  return header;
}

function endOfCentralDirectory(count: number, size: number, offset: number): Buffer {
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(END_OF_CENTRAL_DIRECTORY_SIGNATURE, 0);
  footer.writeUInt16LE(0, 4);
  footer.writeUInt16LE(0, 6);
  footer.writeUInt16LE(count, 8);
  footer.writeUInt16LE(count, 10);
  footer.writeUInt32LE(size, 12);
  footer.writeUInt32LE(offset, 16);
  footer.writeUInt16LE(0, 20);
  return footer;
}

/**
 * Rend unique une archive produite par `rewriteArchive`, sans toucher à son contenu : `tag` devient le commentaire ZIP,
 * que tous les lecteurs ignorent.
 */
export async function tagArchive(filePath: string, tag: string): Promise<void> {
  const comment = Buffer.from(tag, 'ascii');
  const ending = Buffer.alloc(2 + comment.length);
  ending.writeUInt16LE(comment.length, 0);
  comment.copy(ending, 2);
  const handle = await open(filePath, 'r+');
  try {
    // Les deux derniers octets, nuls jusque-là, donnent la longueur du commentaire.
    const { size } = await handle.stat();
    await handle.write(ending, 0, ending.length, size - 2);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function recordFor(writer: SequentialWriter, entry: ZipEntry, method: number, crc: number, compressed: number, size: number): CentralRecord {
  return {
    name: Buffer.from(entry.name, 'utf8'),
    method,
    time: entry.lastModFileTime,
    date: entry.lastModFileDate,
    crc,
    compressedSize: compressed,
    uncompressedSize: size,
    offset: writer.offset,
    isDirectory: entry.isDirectory,
  };
}

function assertWritable(entry: ZipEntry): void {
  if (entry.isEncrypted) throw new EpubFormatError(msg('epub.entryEncrypted', { name: entry.name }));
  if (entry.compressionMethod !== METHOD_STORED && entry.compressionMethod !== METHOD_DEFLATE) {
    throw new EpubFormatError(msg('epub.entryCompression', { name: entry.name, method: entry.compressionMethod }));
  }
  if (entry.compressedSize > MAX_ZIP32 || entry.uncompressedSize > MAX_ZIP32) {
    throw new EpubFormatError(msg('epub.entryTooLarge', { name: entry.name }));
  }
}

/**
 * Écrit une nouvelle archive EPUB :
 * - `mimetype` en premier, `stored` (sans compression), sans champ extra ;
 * - toutes les autres entrées dans l'ordre d'origine, sous le même nom ;
 * - entrées remplacées (`replacements`) compressées en `deflate` ;
 * - entrées inchangées recopiées octet pour octet (aucune recompression, images comprises) ; seules les entrées
 *   « stockées » non-images sont compressées en `deflate`.
 */
export async function rewriteArchive(
  archive: ZipArchive,
  destination: string,
  replacements: ReadonlyMap<string, Buffer>,
): Promise<void> {
  const source = archive.entries.find((entry) => entry.name === MIMETYPE_ENTRY);
  if (!source) throw new EpubFormatError('epub.mimetypeMissing');
  if (archive.entries.length > MAX_ENTRIES) throw new EpubFormatError('epub.tooManyFiles');

  const writer = await SequentialWriter.create(destination);
  const records: CentralRecord[] = [];
  try {
    const mimetypeRecord = recordFor(writer, source, METHOD_STORED, crc32(MIMETYPE_CONTENT), MIMETYPE_CONTENT.length, MIMETYPE_CONTENT.length);
    records.push(mimetypeRecord);
    await writer.write(localHeader(mimetypeRecord));
    await writer.write(MIMETYPE_CONTENT);

    for (const entry of archive.entries) {
      if (entry.name === MIMETYPE_ENTRY) continue;
      assertWritable(entry);
      const replacement = replacements.get(entry.name);
      const recompressInMemory =
        replacement === undefined &&
        entry.compressionMethod === METHOD_STORED &&
        entry.uncompressedSize > 0 &&
        entry.uncompressedSize <= MAX_DEFLATE_IN_MEMORY &&
        !ALREADY_COMPRESSED.test(entry.name);

      if (replacement !== undefined || recompressInMemory) {
        const content = replacement ?? (await archive.read(entry.name, MAX_DEFLATE_IN_MEMORY));
        const compressed = deflateRawSync(content, { level: 9 });
        const record = recordFor(writer, entry, METHOD_DEFLATE, crc32(content), compressed.length, content.length);
        records.push(record);
        await writer.write(localHeader(record));
        await writer.write(compressed);
        continue;
      }

      const record = recordFor(writer, entry, entry.compressionMethod, entry.crc32, entry.compressedSize, entry.uncompressedSize);
      records.push(record);
      await writer.write(localHeader(record));
      const raw = await archive.openRaw(entry);
      for await (const chunk of raw) await writer.write(chunk as Buffer);
    }

    const directoryOffset = writer.offset;
    let directorySize = 0;
    for (const record of records) {
      const header = centralHeader(record);
      directorySize += header.length;
      await writer.write(header);
    }
    if (writer.offset > MAX_ZIP32) throw new EpubFormatError('epub.rewrittenTooLarge');
    await writer.write(endOfCentralDirectory(records.length, directorySize, directoryOffset));
    await writer.finish();
  } catch (error) {
    await writer.abort();
    throw error;
  }
}
