import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readdirSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import type yauzl from 'yauzl';
import { openZip, visitEntries } from '../cbz/archive.js';
import { INITIAL_MIGRATIONS, listMigrationFiles } from '../db.js';
import { LocalizedError } from '../i18n/text.js';
import { DATABASE_NAME, FOLDERS, SECRET_NAME, SUMMARY_NAME, isBackupPath, summarySchema, type BackupConfig, type BackupSummaryFile } from './content.js';
import { MARGIN_BYTES, freeBytes as readFreeBytes } from './space.js';

/** Refus expliqué à l'administrateur, sur la ligne de commande. */
export class RestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RestoreError';
  }
}

const STAGING_PREFIX = 'restauration-';
const MAX_SUMMARY_BYTES = 256 * 1024 * 1024;
const FILE_TYPE_MASK = 0o170000;
const REGULAR_FILE = 0o100000;
const SQLITE_BUSY = /^SQLITE_(BUSY|LOCKED)/;

export interface RestoreReport {
  summary: Omit<BackupSummaryFile, 'files'>;
  files: number;
  /** Livres décrits par la base dont le fichier manquera. */
  missingBooks: number;
  /** Dossier où les données remplacées sont gardées ; `null` si rien n'a été remplacé. */
  previous: string | null;
}

export interface RestoreOptions {
  /** Vérifie l'archive sans rien remplacer. */
  checkOnly?: boolean;
  freeBytes?: (folder: string) => Promise<number>;
}

const megabytes = (bytes: number): string => `${Math.ceil(bytes / (1024 * 1024))} Mo`;

/** Toutes les entrées, contrôlées avant d'en lire une : `visitEntries` refuse les chemins absolus ou qui remontent. */
async function listEntries(zip: yauzl.ZipFile): Promise<Map<string, yauzl.Entry>> {
  const entries = new Map<string, yauzl.Entry>();
  await visitEntries(zip, (entry) => {
    const type = (entry.externalFileAttributes >>> 16) & FILE_TYPE_MASK;
    if (type !== 0 && type !== REGULAR_FILE) throw new RestoreError(`L'archive contient autre chose que des fichiers : « ${entry.fileName} ».`);
    if (entry.isEncrypted()) throw new RestoreError(`L'archive contient un fichier chiffré : « ${entry.fileName} ».`);
    if (entries.has(entry.fileName)) throw new RestoreError(`L'archive contient deux fois « ${entry.fileName} ».`);
    entries.set(entry.fileName, entry);
    return true;
  });
  return entries;
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) reject(error ?? new Error('unreadable entry'));
      else resolve(stream);
    });
  });
}

async function readSummary(zip: yauzl.ZipFile, entries: Map<string, yauzl.Entry>): Promise<BackupSummaryFile> {
  const entry = entries.get(SUMMARY_NAME);
  if (!entry) throw new RestoreError("Ce fichier n'est pas une sauvegarde complète d'Elzevir.");
  if (entry.uncompressedSize > MAX_SUMMARY_BYTES) throw new RestoreError('Le sommaire de la sauvegarde est démesuré.');
  const chunks: Buffer[] = [];
  for await (const chunk of await openEntry(zip, entry)) chunks.push(chunk as Buffer);
  let content: unknown;
  try {
    content = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RestoreError('Le sommaire de la sauvegarde est illisible.');
  }
  const summary = summarySchema.safeParse(content);
  if (!summary.success) throw new RestoreError("Le sommaire de la sauvegarde n'est pas dans un format connu de cette version.");
  const seen = new Set<string>();
  for (const file of summary.data.files) {
    if (!isBackupPath(file.path)) throw new RestoreError(`Chemin refusé dans la sauvegarde : « ${file.path} ».`);
    if (seen.has(file.path)) throw new RestoreError(`La sauvegarde décrit deux fois « ${file.path} ».`);
    seen.add(file.path);
    if (entries.get(file.entry)?.uncompressedSize !== file.size) throw new RestoreError(`Fichier absent ou incomplet dans la sauvegarde : « ${file.path} ».`);
  }
  for (const required of [DATABASE_NAME, SECRET_NAME]) {
    if (!seen.has(required)) throw new RestoreError(`La sauvegarde n'a pas de fichier « ${required} ».`);
  }
  return summary.data;
}

/** Contrôle la base extraite et compte les livres dont le fichier n'est pas dans `books`. */
function checkDatabase(file: string, books: (filePath: string) => boolean): number {
  let db: Database.Database;
  try {
    db = new Database(file, { fileMustExist: true });
  } catch {
    throw new RestoreError('La base de la sauvegarde est illisible.');
  }
  try {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new RestoreError('La base de la sauvegarde est abîmée.');
    const applied = new Set(db.prepare<[], { name: string }>('SELECT name FROM schema_migrations').all().map(({ name }) => name));
    const known = new Set([...INITIAL_MIGRATIONS, ...listMigrationFiles()]);
    const newer = [...applied].filter((name) => !known.has(name));
    if (newer.length > 0) {
      throw new RestoreError(`La sauvegarde vient d'une version plus récente du serveur (${newer.join(', ')}) : mettez d'abord le serveur à jour.`);
    }
    if (INITIAL_MIGRATIONS.some((name) => !applied.has(name))) throw new RestoreError('La base de la sauvegarde est trop ancienne pour cette version.');
    return db.prepare<[], { file_path: string }>('SELECT file_path FROM books').all().filter((row) => !books(row.file_path)).length;
  } catch (error) {
    if (error instanceof RestoreError) throw error;
    throw new RestoreError("La base de la sauvegarde n'est pas une base d'Elzevir.");
  } finally {
    db.close();
  }
}

/** Refuse de continuer si un serveur a la base ouverte. Une base illisible ne se vérifie pas : c'est peut-être pour elle qu'on restaure. */
function assertStopped(databasePath: string): void {
  if (!existsSync(databasePath)) return;
  let db: Database.Database | undefined;
  try {
    db = new Database(databasePath, { fileMustExist: true, timeout: 1_000 });
    // En WAL, un serveur garde un verrou partagé sur la base tant qu'il la tient ouverte.
    db.pragma('locking_mode = EXCLUSIVE');
    db.exec('BEGIN EXCLUSIVE; ROLLBACK');
  } catch (error) {
    if (SQLITE_BUSY.test(String((error as { code?: unknown }).code))) {
      throw new RestoreError('Le serveur est en marche : arrêtez-le avant de restaurer.');
    }
  } finally {
    db?.close();
  }
}

/** Remplace les données par celles de `staging`. Au moindre échec, tout est remis en place. */
async function swap(dataDir: string, staging: string, aside: string, names: string[]): Promise<boolean> {
  const done: Array<{ from: string; to: string }> = [];
  const move = async (from: string, to: string): Promise<void> => {
    await rename(from, to);
    done.push({ from, to });
  };
  await mkdir(aside);
  try {
    for (const name of names) {
      const current = path.join(dataDir, name);
      if (existsSync(current)) await move(current, path.join(aside, name));
    }
    const replaced = done.length > 0;
    for (const name of await readdir(staging)) await move(path.join(staging, name), path.join(dataDir, name));
    if (!replaced) await rm(aside, { recursive: true });
    return replaced;
  } catch (error) {
    for (const { from, to } of done.reverse()) await rename(to, from);
    await rm(aside, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Restaure une sauvegarde du serveur, arrêté. L'archive est extraite et vérifiée à côté des données, qui ne sont
 * remplacées qu'ensuite, par simple renommage, et gardées dans un dossier `avant-restauration-…`.
 */
export async function restoreBackup(config: BackupConfig, archivePath: string, options: RestoreOptions = {}): Promise<RestoreReport> {
  const { dataDir } = config;
  if (!options.checkOnly) assertStopped(config.databasePath);
  await mkdir(dataDir, { recursive: true });
  // Reste d'une restauration interrompue pendant l'extraction.
  for (const name of readdirSync(dataDir)) {
    if (name.startsWith(STAGING_PREFIX)) await rm(path.join(dataDir, name), { recursive: true, force: true });
  }
  const staging = path.join(dataDir, `${STAGING_PREFIX}${randomUUID()}`);
  let zip: yauzl.ZipFile | undefined;
  try {
    zip = await openZip(archivePath);
    const entries = await listEntries(zip);
    const { files, ...summary } = await readSummary(zip, entries);
    const needed = files.reduce((total, { size }) => total + size, MARGIN_BYTES);
    const free = await (options.freeBytes ?? readFreeBytes)(dataDir);
    if (free < needed) throw new RestoreError(`Espace disque insuffisant : ${megabytes(needed)} nécessaires, ${megabytes(free)} libres.`);

    await mkdir(staging, { mode: 0o700 });
    for (const { path: name, entry, sha256 } of files) {
      const destination = path.join(staging, name);
      await mkdir(path.dirname(destination), { recursive: true });
      const hash = createHash('sha256');
      const source = await openEntry(zip, entries.get(entry)!);
      await pipeline(
        source,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(destination, { flags: 'wx', mode: name === SECRET_NAME || name === DATABASE_NAME ? 0o600 : 0o644 }),
      );
      if (hash.digest('hex') !== sha256) throw new RestoreError(`Fichier abîmé dans la sauvegarde : « ${name} ».`);
    }
    // Sans les livres, ceux qui sont déjà là restent en place.
    const replaced = FOLDERS.filter((folder) => summary.books || folder !== 'books');
    const restored = new Set(files.map((file) => file.path));
    const missingBooks = checkDatabase(path.join(staging, DATABASE_NAME), (filePath) =>
      summary.books ? restored.has(`books/${filePath}`) : existsSync(path.join(config.booksDir, filePath)),
    );
    const database = await open(path.join(staging, DATABASE_NAME), 'r+');
    await database.sync().finally(() => database.close());
    const report = { summary, files: files.length, missingBooks };
    if (options.checkOnly) return { ...report, previous: null };

    assertStopped(config.databasePath);
    const aside = path.join(dataDir, `avant-restauration-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`);
    // Le journal appartient à la base remplacée : laissé là, il abîmerait la nouvelle.
    const kept = await swap(dataDir, staging, aside, [DATABASE_NAME, `${DATABASE_NAME}-wal`, `${DATABASE_NAME}-shm`, SECRET_NAME, ...replaced]);
    return { ...report, previous: kept ? aside : null };
  } catch (error) {
    if (error instanceof RestoreError) throw error;
    // Archive illisible, ou erreur de zlib : le reste (droits, disque) garde son message.
    if (error instanceof LocalizedError) throw new RestoreError(`Archive refusée : ${error.text('fr')}`);
    throw error;
  } finally {
    zip?.close();
    await rm(staging, { recursive: true, force: true });
  }
}
