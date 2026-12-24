import path from 'node:path';
import type { ZipArchive } from './unzip.js';

const MAX_COVER_BYTES = 20 * 1024 * 1024;

export type CoverExtension = 'jpg' | 'png' | 'gif' | 'webp';

export interface ExtractedCover {
  data: Buffer;
  extension: CoverExtension;
}

/** Détermine le format réel d'une image d'après ses premiers octets (et non d'après son extension). */
export function sniffImageExtension(data: Buffer): CoverExtension | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (data.length >= 6 && ['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString('latin1'))) return 'gif';
  if (data.length >= 12 && data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'webp';
  }
  return null;
}

/** Résout un `href` du manifeste (relatif à l'OPF, éventuellement encodé en URL) en nom d'entrée ZIP. */
export function resolveEntryPath(opfPath: string, href: string): string {
  const withoutQuery = href.split(/[?#]/)[0] ?? '';
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    decoded = withoutQuery;
  }
  const base = path.posix.dirname(opfPath);
  const joined = decoded.startsWith('/') ? decoded.slice(1) : path.posix.join(base === '.' ? '' : base, decoded);
  return path.posix.normalize(joined).replace(/^\/+/, '');
}

function findEntryName(archive: ZipArchive, wanted: string): string | null {
  const exact = archive.find(wanted);
  if (exact) return exact.name;
  const lower = wanted.toLowerCase();
  return archive.entries.find((entry) => entry.name.toLowerCase() === lower)?.name ?? null;
}

/**
 * Extrait la couverture désignée par l'OPF (`coverHref`), ou à défaut une image nommée « cover ».
 * Retourne `null` si aucune image exploitable n'est trouvée (ce n'est pas une erreur).
 */
export async function extractCover(archive: ZipArchive, opfPath: string, coverHref: string | null): Promise<ExtractedCover | null> {
  const candidates: string[] = [];
  if (coverHref) {
    const name = findEntryName(archive, resolveEntryPath(opfPath, coverHref));
    if (name) candidates.push(name);
  }
  if (candidates.length === 0) {
    const fallback = archive.entries.find((entry) => /(^|\/)cover\.(jpe?g|png|gif|webp)$/i.test(entry.name));
    if (fallback) candidates.push(fallback.name);
  }
  for (const name of candidates) {
    const data = await archive.read(name, MAX_COVER_BYTES).catch(() => null);
    const extension = data ? sniffImageExtension(data) : null;
    if (data && extension) return { data, extension };
  }
  return null;
}
