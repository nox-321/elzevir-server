/** Identifiant Elzevir d'un livre, tel qu'il est écrit dans son fichier. Jamais un ISBN, jamais l'identifiant du paquet. */
const PREFIX = 'urn:elzevir:';
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const EXACT = new RegExp(`^${PREFIX}(${UUID})$`, 'i');
const COMMENT = new RegExp(`<!-- ${PREFIX}(${UUID}) -->\\n?`, 'gi');

export const toUrn = (uuid: string): string => `${PREFIX}${uuid}`;

/** UUID d'un identifiant Elzevir, en minuscules ; `null` pour tout autre identifiant. */
export function readUrn(value: string): string | null {
  return EXACT.exec(value.trim())?.[1]?.toLowerCase() ?? null;
}

/** Identifiant porté par un `ComicInfo.xml`, en commentaire : son schéma n'a pas de champ pour cela. */
export function findInComment(xml: string): string | null {
  return [...xml.matchAll(COMMENT)].at(-1)?.[1]?.toLowerCase() ?? null;
}

/** Pose l'identifiant à la fin d'un `ComicInfo.xml`, à la place d'un précédent. */
export function setInComment(xml: string, uuid: string): string {
  const bare = xml.replace(COMMENT, '');
  return `${bare}${bare.endsWith('\n') ? '' : '\n'}<!-- ${toUrn(uuid)} -->\n`;
}
