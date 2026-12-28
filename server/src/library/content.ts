import { createHash } from 'node:crypto';
import { openZip, visitEntries } from '../cbz/archive.js';

/** Ce qu'une correction de la fiche change, ou qui ne dit rien du contenu. */
const DETAILS = /(\.opf|(^|\/)comicinfo\.xml|^mimetype|\/)$/i;

/** Empreinte de ce que contient un livre, sa fiche mise à part ; `null` si le fichier ne se lit pas. */
async function contentSignature(filePath: string): Promise<string | null> {
  try {
    const zip = await openZip(filePath);
    try {
      const entries: string[] = [];
      await visitEntries(zip, (entry) => {
        if (!DETAILS.test(entry.fileName)) entries.push(JSON.stringify([entry.fileName, entry.crc32, entry.uncompressedSize]));
        return true;
      });
      return entries.length === 0 ? null : createHash('sha256').update(entries.sort().join('\n')).digest('hex');
    } finally {
      zip.close();
    }
  } catch {
    return null;
  }
}

/** Deux livres au même contenu : une position de lecture vaut pour l'un et l'autre. */
export async function sameContent(a: string, b: string): Promise<boolean> {
  const [first, second] = await Promise.all([a, b].map(contentSignature));
  return first !== null && first === second;
}
