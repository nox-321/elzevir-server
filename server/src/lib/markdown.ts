/** Caractères de contrôle, sauts de ligne exclus, et inversions du sens d'écriture, qui feraient lire autre chose que le texte. */
const INVISIBLE = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g;

/**
 * Texte sans aucun effet dans un document Markdown (CommonMark, GitHub, Obsidian), HTML compris : tout caractère de mise en
 * forme est échappé, même au milieu d'une ligne. Une seule ligne en sortie.
 */
export function escapeMarkdown(value: string): string {
  return value
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>&~|$#^={}%]/g, '\\$&')
    .replace(/:(?=\/\/)/g, '\\:')
    .replace(/^([-+])/, '\\$1')
    .replace(/^(\d+)([.)])/, '$1\\$2');
}

/** Lignes non vides d'un texte, échappées. */
export function markdownLines(value: string): string[] {
  return value
    .split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)
    .map(escapeMarkdown)
    .filter((line) => line !== '');
}
