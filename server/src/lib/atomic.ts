import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, mkdir, open, rename, rm, unlink } from 'node:fs/promises';
import path from 'node:path';

/** Supprime un fichier sans échouer s'il n'existe pas. */
export async function removeQuiet(filePath: string): Promise<void> {
  await rm(filePath, { force: true });
}

/** Écrit `data` dans un fichier temporaire voisin, le synchronise sur disque, puis le renomme (atomique). */
export async function atomicWriteFile(destination: string, data: Buffer): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true });
  const temp = `${destination}.${randomUUID()}.part`;
  try {
    const handle = await open(temp, 'w');
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, destination);
  } catch (error) {
    await removeQuiet(temp);
    throw error;
  }
}

/** Renomme `source` vers `destination`, en remplaçant atomiquement un fichier existant. */
export async function atomicReplace(source: string, destination: string): Promise<void> {
  await rename(source, destination);
}

/**
 * Publie `source` dans `directory` sous `<baseName>.<extension>`, en ajoutant `-2`, `-3`… en cas de collision.
 * Le déplacement est atomique et ne remplace jamais un fichier existant (lien dur puis suppression de la source ;
 * copie exclusive si le système de fichiers ne gère pas les liens durs).
 * Retourne le nom de fichier final (sans dossier).
 */
export async function publishUnique(
  source: string,
  directory: string,
  baseName: string,
  extension: string,
): Promise<string> {
  await mkdir(directory, { recursive: true });
  for (let attempt = 1; attempt < 10_000; attempt += 1) {
    const suffix = attempt === 1 ? '' : `-${attempt}`;
    const fileName = `${baseName}${suffix}.${extension}`;
    const destination = path.join(directory, fileName);
    try {
      await link(source, destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV') {
        try {
          await copyFile(source, destination, constants.COPYFILE_EXCL);
        } catch (copyError) {
          if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') continue;
          throw copyError;
        }
        await unlink(source);
        return fileName;
      }
      throw error;
    }
    await unlink(source);
    return fileName;
  }
  throw new Error('Impossible de trouver un nom de fichier libre.');
}
