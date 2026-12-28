import { createHash } from 'node:crypto';
import { rm, lstat, open, readdir, stat, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable, addAbortSignal, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import yazl from 'yazl';
import { readRange } from '../cbz/archive.js';
import type { Db } from '../db.js';
import { SERVER_VERSION } from '../lib/version.js';
import { DATABASE_NAME, SECRET_NAME, SUMMARY_NAME, type BackupConfig, type BackupSummaryFile } from './content.js';

/** Un fichier plus petit est lu d'un coup : sa taille ne peut plus changer pendant qu'on l'écrit. */
const SMALL_BYTES = 4 * 1024 * 1024;
/** Copies de la base au plus, quand des livres changent pendant la sauvegarde. */
const MAX_ROUNDS = 5;
const SQLITE_HEADER = 'SQLite format 3\0';
const MODULE_STAGING = /^\.install-/;

export interface BackupSource {
  config: BackupConfig;
  db: Db;
}

interface FolderFile {
  /** Chemin dans la sauvegarde, avec des `/`. */
  path: string;
  file: string;
  size: number;
}

/** Fichiers ordinaires d'un dossier : ni lien, ni socket. Un fichier disparu entre-temps est ignoré. */
async function* walk(folder: string, prefix: string): AsyncGenerator<FolderFile> {
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    const file = path.join(folder, entry.name);
    const name = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) yield* walk(file, name);
    else if (entry.isFile()) {
      const info = await lstat(file).catch(() => null);
      if (info) yield { path: name, file, size: info.size };
    }
  }
}

/** Code et données des modules, sans leurs fichiers temporaires ni les installations en cours. */
async function* walkModules(folder: string): AsyncGenerator<FolderFile> {
  for await (const file of walk(folder, 'modules')) {
    const [, id = '', inner = ''] = file.path.split('/');
    if (!MODULE_STAGING.test(id) && inner !== 'tmp') yield file;
  }
}

async function readHeader(file: string, length: number): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, 0);
    return buffer.toString('latin1', 0, bytesRead);
  } finally {
    await handle.close();
  }
}

const isSqlite = async (file: string): Promise<boolean> =>
  (await readHeader(file, SQLITE_HEADER.length).catch(() => '')) === SQLITE_HEADER;

export interface BackupSize {
  /** Octets à écrire dans l'archive, avant compression. */
  total: number;
  /** Place demandée dans `tmpDir` pour les copies des bases. */
  temporary: number;
}

/** Taille d'une sauvegarde, majorée : sans compter la compression. */
export async function measureBackup({ config }: BackupSource, books: boolean): Promise<BackupSize> {
  const sizeOf = async (file: string): Promise<number> => (await stat(file).catch(() => null))?.size ?? 0;
  const database = (await sizeOf(config.databasePath)) + (await sizeOf(`${config.databasePath}-wal`));
  let total = database;
  let largest = 0;
  for (const folder of [...(books ? [config.booksDir] : []), config.coversDir, config.fontsDir]) {
    for await (const { size } of walk(folder, '')) total += size;
  }
  for await (const { size, file } of walkModules(config.modulesDir)) {
    total += size;
    if (size > largest && (await isSqlite(file))) largest = size;
  }
  // La copie de la base est refaite avant que la précédente soit effacée.
  return { total, temporary: 2 * database + largest };
}

class ArchiveWriter {
  readonly files = new Map<string, BackupSummaryFile['files'][number]>();
  private readonly names = new Set<string>();
  private readonly zip = new yazl.ZipFile();
  private readonly abort = new AbortController();
  private readonly finished: Promise<void>;

  constructor(output: Writable, signal: AbortSignal) {
    const stop = (error: unknown): void => this.abort.abort(error);
    if (signal.aborted) stop(signal.reason);
    else signal.addEventListener('abort', () => stop(signal.reason), { once: true });
    this.zip.on('error', stop);
    this.finished = pipeline(this.zip.outputStream, output, { signal: this.abort.signal });
    // Une sortie fermée (téléchargement annulé, disque plein) arrête la lecture en cours.
    this.finished.catch(stop);
  }

  /** Ajoute `size` octets exactement, sous un nom encore libre, et rend leurs empreintes. */
  async add(name: string, source: AsyncIterable<Buffer>, size: number, { compress, mtime }: { compress: boolean; mtime?: Date }): Promise<string> {
    this.abort.signal.throwIfAborted();
    let entry = name;
    for (let copy = 2; this.names.has(entry); copy += 1) entry = `changed-${copy}/${name}`;
    this.names.add(entry);
    const sha256 = createHash('sha256');
    const md5 = createHash('md5');
    const hashed = async function* (): AsyncGenerator<Buffer> {
      for await (const chunk of source) {
        sha256.update(chunk);
        md5.update(chunk);
        yield chunk;
      }
    };
    const stream = addAbortSignal(this.abort.signal, Readable.from(hashed(), { objectMode: false }));
    await new Promise<void>((resolve, reject) => {
      stream.once('end', resolve);
      stream.once('error', reject);
      this.zip.addReadStream(stream, entry, { size, compress, mode: 0o100600, ...(mtime ? { mtime } : {}) });
    });
    this.files.set(name, { path: name, entry, size, sha256: sha256.digest('hex') });
    return md5.digest('hex');
  }

  /** Ajoute un fichier du disque ; `null` s'il n'existe plus. */
  async addFile(name: string, file: string, compress: boolean): Promise<string | null> {
    let handle: FileHandle;
    try {
      handle = await open(file, 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      const { size, mtime } = await handle.stat();
      if (size <= SMALL_BYTES) {
        const content = await handle.readFile();
        return await this.add(name, Readable.from([content]), content.length, { compress, mtime });
      }
      return await this.add(name, readPadded(handle, size), size, { compress, mtime });
    } finally {
      await handle.close();
    }
  }

  async finish(summary: Omit<BackupSummaryFile, 'files'>): Promise<void> {
    const content = Buffer.from(JSON.stringify({ ...summary, files: [...this.files.values()] } satisfies BackupSummaryFile));
    await this.add(SUMMARY_NAME, Readable.from([content]), content.length, { compress: true });
    this.zip.end();
    await this.finished;
  }

  /** Abandonne l'archive. Rend la vraie cause : une sortie fermée se voit d'abord à la lecture interrompue. */
  async cancel(error: unknown): Promise<unknown> {
    const cause = this.abort.signal.aborted ? (this.abort.signal.reason as unknown) : error;
    this.abort.abort(error);
    await this.finished.catch(() => undefined);
    return cause ?? error;
  }
}

/** `size` octets, complétés par des zéros si le fichier raccourcit : pour un livre, l'empreinte le révèle et il est recopié. */
async function* readPadded(handle: FileHandle, size: number): AsyncGenerator<Buffer> {
  let sent = 0;
  try {
    for await (const chunk of readRange(handle, 0, size)) {
      sent += chunk.length;
      yield chunk;
    }
  } catch (error) {
    if ((await handle.stat()).size >= size) throw error;
    while (sent < size) {
      const zeros = Buffer.alloc(Math.min(256 * 1024, size - sent));
      sent += zeros.length;
      yield zeros;
    }
  }
}

interface BookFile {
  file_path: string;
  file_hash_md5: string;
}

const listBooks = (db: Db): BookFile[] => db.prepare<[], BookFile>('SELECT file_path, file_hash_md5 FROM books ORDER BY id').all();

/** Copie la base en un seul fichier, sans journal à côté, et rend les livres qu'elle décrit. */
async function snapshot(db: Db, destination: string): Promise<BookFile[]> {
  await db.backup(destination);
  const copy = new Database(destination);
  try {
    copy.pragma('journal_mode = DELETE');
    // Le serveur copié fonctionne : sans cela, la restauration prendrait ses modules pour les responsables d'un arrêt brutal.
    copy.prepare('UPDATE modules SET guard = NULL').run();
    return listBooks(copy);
  } finally {
    copy.close();
  }
}

/** Copie d'une base SQLite de module, ou `false` si elle ne s'ouvre pas : le fichier est alors pris tel quel. */
async function copyModuleDatabase(file: string, destination: string): Promise<boolean> {
  try {
    const source = new Database(file, { readonly: true, fileMustExist: true });
    try {
      await source.backup(destination);
    } finally {
      source.close();
    }
    return true;
  } catch {
    await rm(destination, { force: true });
    return false;
  }
}

/**
 * Écrit dans `output` l'archive zip de tout le serveur, qui continue de fonctionner. La base et les livres vont ensemble :
 * un livre corrigé pendant la copie est recopié, et la base avec lui.
 */
export async function writeBackup(
  { config, db }: BackupSource,
  { books, output, signal, workDir }: { books: boolean; output: Writable; signal: AbortSignal; workDir: string },
): Promise<void> {
  const archive = new ArchiveWriter(output, signal);
  const databaseCopy = path.join(workDir, DATABASE_NAME);
  try {
    let described: BookFile[];
    if (books) {
      const copied = new Map<string, string | null>();
      const settled = new Set<string>();
      const copyChanged = async (rows: BookFile[]): Promise<boolean> => {
        let stale = false;
        for (const { file_path: filePath, file_hash_md5: expected } of rows) {
          if (settled.has(filePath) || copied.get(filePath) === expected) continue;
          const before = copied.get(filePath);
          const hash = await archive.addFile(`books/${filePath}`, path.join(config.booksDir, filePath), false);
          copied.set(filePath, hash);
          if (hash === expected) continue;
          // Même écart deux fois de suite : le fichier était déjà absent ou abîmé, il est sauvegardé en l'état.
          if (before === hash) settled.add(filePath);
          else stale = true;
        }
        return stale;
      };
      await copyChanged(listBooks(db));
      for (let round = 1; ; round += 1) {
        described = await snapshot(db, databaseCopy);
        if (!(await copyChanged(described)) || round === MAX_ROUNDS) break;
      }
      const kept = new Set(described.map(({ file_path: filePath }) => `books/${filePath}`));
      for (const name of archive.files.keys()) if (!kept.has(name)) archive.files.delete(name);
    } else {
      await snapshot(db, databaseCopy);
    }
    await archive.addFile(DATABASE_NAME, databaseCopy, true);
    await archive.addFile(SECRET_NAME, path.join(config.dataDir, SECRET_NAME), true);

    for await (const { path: name, file } of walk(config.coversDir, 'covers')) await archive.addFile(name, file, false);
    for await (const { path: name, file } of walk(config.fontsDir, 'fonts')) await archive.addFile(name, file, true);
    const moduleCopy = path.join(workDir, 'module.db');
    for await (const { path: name, file } of walkModules(config.modulesDir)) {
      const owner = /^(.*)-(wal|shm|journal)$/.exec(file)?.[1];
      if (owner && (await isSqlite(owner))) continue;
      const copied = (await isSqlite(file)) && (await copyModuleDatabase(file, moduleCopy));
      await archive.addFile(name, copied ? moduleCopy : file, true);
      if (copied) await rm(moduleCopy, { force: true });
    }
    await archive.finish({ format: 1, elzevir: SERVER_VERSION, created_at: Math.floor(Date.now() / 1000), books });
  } catch (error) {
    throw await archive.cancel(error);
  }
}
