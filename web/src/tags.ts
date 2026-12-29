/** Même limite que le serveur. */
export const MAX_TAG_LENGTH = 100;

/** Sert à reconnaître deux écritures de la même étiquette : casse et accents ignorés, comme sur le serveur. */
export const tagKey = (tag: string): string =>
  tag
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** Ajoute ce qui a été tapé ou collé : une virgule, un point-virgule ou une fin de ligne sépare deux étiquettes. */
export function addTags(tags: readonly string[], typed: string): string[] {
  const result = [...tags];
  const known = new Set(tags.map(tagKey));
  for (const part of typed.split(/[,;\n]/)) {
    const tag = part.replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LENGTH).trim();
    if (tag === '' || known.has(tagKey(tag))) continue;
    known.add(tagKey(tag));
    result.push(tag);
  }
  return result;
}
