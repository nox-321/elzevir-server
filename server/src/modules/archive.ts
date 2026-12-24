import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type yauzl from 'yauzl';
import { CbzFormatError, isListingTooLarge, openZip, visitEntries } from '../cbz/archive.js';
import { msg } from '../i18n/text.js';
import { ModuleFormatError } from './errors.js';
import { ENTRY_NAME, MANIFEST_NAME, parseManifest, type ModuleManifest } from './manifest.js';

const MEBIBYTE = 1024 * 1024;
export const MAX_MODULE_ZIP_BYTES = 20 * MEBIBYTE;
const MAX_UNPACKED_BYTES = 100 * MEBIBYTE;
const MAX_ENTRIES = 5_000;
const MAX_MANIFEST_BYTES = 64 * 1024;

const FILE_TYPE_MASK = 0o170000;
const REGULAR_FILE = 0o100000;
const DIRECTORY = 0o040000;

/** Ajoutés par le Finder de macOS. */
const SYSTEM_FILE = /^__MACOSX\/|(^|\/)\.DS_Store$/;

/** Erreurs du système de fichiers dues aux noms de l'archive, pas au serveur. */
const NAME_ERRORS = new Set(['EEXIST', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG', 'EINVAL', 'ENOENT']);

interface PlannedFile {
  entry: yauzl.Entry;
  name: string;
}

/** Contrôle toutes les entrées avant d'en écrire une seule. Le nom a déjà été décodé et vérifié par `visitEntries`. */
async function planFiles(zip: yauzl.ZipFile): Promise<PlannedFile[]> {
  if (isListingTooLarge(zip)) throw new ModuleFormatError('cbz.listingTooLarge');
  const files: PlannedFile[] = [];
  const seen = new Set<string>();
  let entries = 0;
  let unpacked = 0;
  await visitEntries(zip, (entry) => {
    const name = entry.fileName;
    entries += 1;
    if (entries > MAX_ENTRIES) throw new ModuleFormatError('epub.tooManyFiles');
    // Les 16 bits de poids fort portent le mode Unix ; 0 si l'archive vient d'un système sans mode.
    const type = (entry.externalFileAttributes >>> 16) & FILE_TYPE_MASK;
    if (type !== 0 && type !== REGULAR_FILE && type !== DIRECTORY) throw new ModuleFormatError('modules.link');
    // yauzl tolère « a/./b » et les caractères de contrôle.
    const segments = name.replace(/\/$/, '').split('/');
    if (/[\0-\x1f\\]/.test(name) || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw new ModuleFormatError('cbz.unsafePath');
    }
    if (entry.isEncrypted()) throw new ModuleFormatError('modules.encrypted');
    unpacked += entry.uncompressedSize;
    if (unpacked > MAX_UNPACKED_BYTES) throw new ModuleFormatError('cbz.unpackedTooLarge');
    if (name.endsWith('/') || SYSTEM_FILE.test(name)) return true;
    if (seen.has(name)) throw new ModuleFormatError('modules.duplicate');
    seen.add(name);
    files.push({ entry, name });
    return true;
  });
  for (const required of [MANIFEST_NAME, ENTRY_NAME]) {
    if (!seen.has(required)) throw new ModuleFormatError(required === MANIFEST_NAME ? 'modules.manifestMissing' : 'modules.entryMissing');
  }
  return files;
}

function openEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) reject(error ?? new Error('unreadable entry'));
      else resolve(stream);
    });
  });
}

/**
 * Extrait le zip d'un module dans `folder`, un dossier neuf que l'appelant supprime en cas d'échec. Tout est écrit en
 * fichiers ordinaires. La taille annoncée de chaque entrée est un plafond : yauzl interrompt une entrée qui le dépasse.
 */
export async function extractModule(zipPath: string, folder: string): Promise<ModuleManifest> {
  await mkdir(folder, { recursive: true });
  try {
    const zip = await openZip(zipPath);
    try {
      for (const { entry, name } of await planFiles(zip)) {
        const destination = path.join(folder, name);
        await mkdir(path.dirname(destination), { recursive: true });
        await pipeline(await openEntry(zip, entry), createWriteStream(destination, { flags: 'wx', mode: 0o644 }));
      }
    } finally {
      zip.close();
    }
  } catch (error) {
    if (error instanceof ModuleFormatError) throw error;
    if (error instanceof CbzFormatError) throw new ModuleFormatError(error.text);
    const { code, syscall } = error as NodeJS.ErrnoException;
    // Une erreur du disque (place, droits) n'est pas la faute de l'archive ; celles de zlib et de yauzl le sont.
    if (syscall !== undefined && !NAME_ERRORS.has(code ?? '')) throw error;
    throw new ModuleFormatError('modules.corrupt');
  }
  const manifestPath = path.join(folder, MANIFEST_NAME);
  if ((await lstat(manifestPath)).size > MAX_MANIFEST_BYTES) throw new ModuleFormatError('modules.manifestJson');
  const manifest = parseManifest(await readFile(manifestPath, 'utf8'));
  if (manifest.ui) {
    const panel = await lstat(path.join(folder, manifest.ui.panel)).catch(() => null);
    if (!panel?.isFile()) throw new ModuleFormatError(msg('modules.panelMissing', { path: manifest.ui.panel }));
  }
  // Sans ce fichier, « .js » désignerait un module CommonJS.
  await writeFile(path.join(folder, 'package.json'), '{ "type": "module" }\n', { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  return manifest;
}
