import { foldText } from '../lib/fold.js';

/** Mêmes limites que la saisie dans l'interface. */
export const MAX_TAGS = 100;
export const MAX_TAG_LENGTH = 100;

/** Une étiquette sans espaces superflus ; `null` si elle est vide ou trop longue pour en être une. */
export function cleanTag(value: string): string | null {
  const tag = value.normalize('NFC').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return tag === '' || tag.length > MAX_TAG_LENGTH ? null : tag;
}

/** Étiquettes propres, sans doublon à la casse et aux accents près : la première écriture est gardée. */
export function cleanTags(values: Iterable<string>): string[] {
  const tags = new Map<string, string>();
  for (const value of values) {
    const tag = cleanTag(value);
    if (tag !== null && !tags.has(foldText(tag))) tags.set(foldText(tag), tag);
  }
  return [...tags.values()].slice(0, MAX_TAGS);
}

/** Étiquettes d'un livre après une correction de plusieurs livres. */
export function changeTags(tags: readonly string[], add: readonly string[], remove: readonly string[]): string[] {
  const removed = new Set(remove.map(foldText));
  return cleanTags([...tags.filter((tag) => !removed.has(foldText(tag))), ...add]);
}
