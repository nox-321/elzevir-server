import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import path from 'node:path';

/** Place laissée au serveur, en plus de la sauvegarde. */
export const MARGIN_BYTES = 100 * 1024 * 1024;

/** Dossier existant le plus proche. */
export function nearestFolder(folder: string): string {
  return existsSync(folder) || path.dirname(folder) === folder ? folder : nearestFolder(path.dirname(folder));
}

/** Octets libres pour un utilisateur ordinaire sur le disque de `folder`, qui peut ne pas exister encore. */
export async function freeBytes(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(nearestFolder(folder));
  return bavail * bsize;
}

/** Trop peu de place pour continuer sans risque. */
export class NoSpaceError extends Error {}

/** Disque plein, ou presque. */
export const isFull = (error: unknown): boolean =>
  error instanceof NoSpaceError || ['ENOSPC', 'EDQUOT', 'SQLITE_FULL'].includes((error as NodeJS.ErrnoException).code ?? '');
