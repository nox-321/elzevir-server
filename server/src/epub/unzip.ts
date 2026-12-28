import { open as openFile } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { XMLParser } from 'fast-xml-parser';
import yauzl from 'yauzl';
import type { PlainKey } from '../i18n/messages.js';
import { LocalizedError, msg, type LocalizedText } from '../i18n/text.js';

/** Archive qui n'est pas un EPUB valide (texte destiné à l'utilisateur). */
export class EpubFormatError extends LocalizedError {
  constructor(text: PlainKey | LocalizedText) {
    super(text);
    this.name = 'EpubFormatError';
  }
}

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const MAX_XML_BYTES = 10 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
const EPUB_MIMETYPE = 'application/epub+zip';

export interface ZipEntry {
  readonly name: string;
  readonly compressionMethod: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly lastModFileTime: number;
  readonly lastModFileDate: number;
  readonly isDirectory: boolean;
  readonly isEncrypted: boolean;
  readonly raw: yauzl.Entry;
}

async function assertZipMagic(filePath: string): Promise<void> {
  const handle = await openFile(filePath, 'r');
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await handle.read(header, 0, 4, 0);
    if (bytesRead < 4 || !header.equals(ZIP_MAGIC)) {
      throw new EpubFormatError('epub.notZip');
    }
  } finally {
    await handle.close();
  }
}

/** Accès en lecture à une archive ZIP (entrées listées d'avance, contenu lu à la demande). */
export class ZipArchive {
  private constructor(
    private readonly zip: yauzl.ZipFile,
    readonly entries: readonly ZipEntry[],
  ) {}

  static async open(filePath: string): Promise<ZipArchive> {
    await assertZipMagic(filePath);
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
      yauzl.open(filePath, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (error, opened) => {
        if (error || !opened) reject(new EpubFormatError(msg('epub.unreadableZip', { detail: error?.message ?? msg('epub.unknownError') })));
        else resolve(opened);
      });
    });
    try {
      const entries = await ZipArchive.listEntries(zip);
      return new ZipArchive(zip, entries);
    } catch (error) {
      zip.close();
      throw error;
    }
  }

  private static listEntries(zip: yauzl.ZipFile): Promise<ZipEntry[]> {
    return new Promise((resolve, reject) => {
      const entries: ZipEntry[] = [];
      zip.on('error', (error) => reject(new EpubFormatError(msg('epub.corruptZip', { detail: error.message }))));
      zip.on('end', () => resolve(entries));
      zip.on('entry', (entry: yauzl.Entry) => {
        entries.push({
          name: entry.fileName,
          compressionMethod: entry.compressionMethod,
          crc32: entry.crc32,
          compressedSize: entry.compressedSize,
          uncompressedSize: entry.uncompressedSize,
          lastModFileTime: entry.lastModFileTime,
          lastModFileDate: entry.lastModFileDate,
          isDirectory: entry.fileName.endsWith('/'),
          isEncrypted: entry.isEncrypted(),
          raw: entry,
        });
        if (entries.length > MAX_ENTRIES) {
          reject(new EpubFormatError('epub.tooManyFiles'));
          return;
        }
        zip.readEntry();
      });
      zip.readEntry();
    });
  }

  find(name: string): ZipEntry | undefined {
    return this.entries.find((entry) => entry.name === name);
  }

  private openStream(entry: ZipEntry, raw: boolean): Promise<Readable> {
    return new Promise((resolve, reject) => {
      const callback = (error: Error | null, stream?: Readable): void => {
        if (error || !stream) reject(new EpubFormatError(msg('epub.entryUnreadable', { name: entry.name, detail: error?.message ?? msg('epub.unknownError') })));
        else resolve(stream);
      };
      if (raw && entry.compressionMethod !== 0) this.zip.openReadStream(entry.raw, { decompress: false, decrypt: null, start: null, end: null }, callback);
      else this.zip.openReadStream(entry.raw, callback);
    });
  }

  /** Flux des octets compressés tels qu'ils sont dans l'archive (sans décompression). */
  openRaw(entry: ZipEntry): Promise<Readable> {
    return this.openStream(entry, true);
  }

  /** Flux du contenu décompressé d'une entrée. */
  openContent(entry: ZipEntry): Promise<Readable> {
    return this.openStream(entry, false);
  }

  /** Lit une entrée en mémoire, en refusant les contenus décompressés plus grands que `maxBytes`. */
  async read(name: string, maxBytes: number): Promise<Buffer> {
    const entry = this.find(name);
    if (!entry) throw new EpubFormatError(msg('epub.entryMissing', { name }));
    if (entry.isEncrypted) throw new EpubFormatError(msg('epub.entryEncrypted', { name }));
    if (entry.uncompressedSize > maxBytes) throw new EpubFormatError(msg('epub.entryTooLarge', { name }));
    const stream = await this.openStream(entry, false);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream) {
      const buffer = chunk as Buffer;
      total += buffer.length;
      if (total > maxBytes) {
        stream.destroy();
        throw new EpubFormatError(msg('epub.entryTooLarge', { name }));
      }
      chunks.push(buffer);
    }
    return Buffer.concat(chunks);
  }

  close(): void {
    this.zip.close();
  }
}

export interface EpubPackage {
  opfPath: string;
  opfXml: string;
}

const containerParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true });

interface ContainerDocument {
  container?: { rootfiles?: { rootfile?: RootFile | RootFile[] } };
}
interface RootFile {
  '@_full-path'?: string;
  '@_media-type'?: string;
}

/**
 * Vérifie la structure EPUB (`mimetype`, `META-INF/container.xml`) et retourne le chemin et le contenu de l'OPF.
 * Le magic ZIP a déjà été contrôlé à l'ouverture de l'archive.
 */
export async function readEpubPackage(archive: ZipArchive): Promise<EpubPackage> {
  if (!archive.find('mimetype')) throw new EpubFormatError('epub.mimetypeMissing');
  const mimetype = (await archive.read('mimetype', 1024)).toString('utf8').trim();
  if (mimetype !== EPUB_MIMETYPE) {
    throw new EpubFormatError(msg('epub.mimetypeInvalid', { found: mimetype.slice(0, 60), expected: EPUB_MIMETYPE }));
  }
  if (!archive.find('META-INF/container.xml')) {
    throw new EpubFormatError('epub.containerMissing');
  }
  const containerXml = (await archive.read('META-INF/container.xml', MAX_XML_BYTES)).toString('utf8');
  let parsed: ContainerDocument;
  try {
    parsed = containerParser.parse(containerXml) as ContainerDocument;
  } catch {
    throw new EpubFormatError('epub.containerUnreadable');
  }
  const rootfiles = parsed.container?.rootfiles?.rootfile;
  const candidates = Array.isArray(rootfiles) ? rootfiles : rootfiles ? [rootfiles] : [];
  const rootfile =
    candidates.find((candidate) => candidate['@_media-type'] === 'application/oebps-package+xml') ?? candidates[0];
  const opfPath = rootfile?.['@_full-path']?.replace(/^\/+/, '');
  if (!opfPath) throw new EpubFormatError('epub.noRootfile');
  if (!archive.find(opfPath)) throw new EpubFormatError(msg('epub.opfMissing', { path: opfPath }));
  const opfXml = (await archive.read(opfPath, MAX_XML_BYTES)).toString('utf8');
  const declared = /^\uFEFF?\s*<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)["']/i.exec(opfXml)?.[1];
  if (declared && !/^utf-?8$/i.test(declared)) {
    throw new EpubFormatError(msg('epub.opfEncoding', { encoding: declared }));
  }
  return { opfPath, opfXml };
}
