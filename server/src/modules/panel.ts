import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

/** Fichiers servis avec le panneau d'un module. */
const SERVED = new Set(['.html', '.js', '.css', '.svg', '.png', '.jpg', '.webp', '.woff2', '.json']);

/** Segments d'un chemin relatif sans surprise : ni remontée, ni fichier caché, ni séparateur Windows. Sinon `null`. */
export function safeSegments(relative: string): string[] | null {
  const segments = relative.split('/');
  return /[\0-\x1f\\]/.test(relative) || segments.some((segment) => segment === '' || segment.startsWith('.')) ? null : segments;
}

/**
 * Chemin, relatif à `codeDir`, du fichier `requested` (encodé, sans barre initiale) du dossier `folder` ; `null` s'il ne
 * doit pas être servi. Un lien symbolique est refusé, où qu'il soit sur le chemin et où qu'il mène.
 */
export async function findPanelFile(codeDir: string, folder: string, requested: string): Promise<{ root: string; file: string } | null> {
  let name: string;
  try {
    name = decodeURIComponent(requested);
  } catch {
    return null;
  }
  if (!safeSegments(name) || !SERVED.has(path.extname(name).toLowerCase())) return null;
  const file = path.join(folder, name);
  try {
    const root = await realpath(codeDir);
    const full = path.join(root, file);
    if ((await realpath(full)) !== full || !(await lstat(full)).isFile()) return null;
    return { root, file };
  } catch {
    // Absent, ou nom que le système de fichiers refuse.
    return null;
  }
}
