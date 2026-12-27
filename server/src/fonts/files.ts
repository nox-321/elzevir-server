import path from 'node:path';
import type { FontRecord } from '../repos/fonts.js';
import { sanitizeFilePart } from '../lib/slug.js';

const MAX_NAME = 60;

export function fontPath(fontsDir: string, { id, format }: Pick<FontRecord, 'id' | 'format'>): string {
  return path.join(fontsDir, `${id}.${format}`);
}

/** Nom de fichier sans extension, réduit aux lettres sans accent, chiffres, « _ » et « - » : il servira sur la liseuse. */
export function fontFileName(originalName: string): string {
  const base = sanitizeFilePart(path.posix.basename(originalName.replaceAll('\\', '/')).replace(/\.[^.]*$/, ''));
  const name = base.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, MAX_NAME).replace(/^-+|-+$/g, '');
  return name || 'police';
}
