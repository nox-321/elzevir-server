/**
 * Adresses trouvées dans un livre. Fonctions pures : aucune ne suit de lien.
 */

/** Schéma propre au lecteur : le navigateur ne sait pas l'ouvrir, un lien externe ne part donc jamais tout seul. */
const EXTERNAL_PREFIX = 'elzevir-external:';

export type BookHref = { kind: 'internal'; href: string } | { kind: 'external'; url: string } | { kind: 'blocked' };

/** Retire ce que les navigateurs ignorent dans une adresse (« java\nscript: » vaut « javascript: »). */
function normalizeUrl(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '').replace(/[\t\n\r]/g, '');
}

/** Lien `<a>` d'un livre : passage du livre, adresse extérieure à proposer, ou schéma refusé. */
export function classifyHref(raw: string): BookHref {
  const href = normalizeUrl(raw);
  if (/^[\\/]{2}/.test(href)) return externalLink(`https:${href}`);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase();
  if (scheme === undefined) return { kind: 'internal', href };
  return ['http', 'https', 'mailto'].includes(scheme) ? externalLink(href) : { kind: 'blocked' };
}

function externalLink(href: string): BookHref {
  return URL.canParse(href) ? { kind: 'external', url: new URL(href).href } : { kind: 'blocked' };
}

/** Valeur à écrire dans le document affiché ; `null` : retirer l'attribut. */
export function neutralizeHref(raw: string): string | null {
  const link = classifyHref(raw);
  if (link.kind === 'blocked') return null;
  return link.kind === 'external' ? EXTERNAL_PREFIX + encodeURIComponent(link.url) : link.href;
}

/** Inverse de `neutralizeHref`, avec un nouveau contrôle du schéma. */
export function readNeutralizedHref(href: string): BookHref {
  if (!href.startsWith(EXTERNAL_PREFIX)) return classifyHref(href);
  try {
    const link = classifyHref(decodeURIComponent(href.slice(EXTERNAL_PREFIX.length)));
    return link.kind === 'external' ? link : { kind: 'blocked' };
  } catch {
    return { kind: 'blocked' };
  }
}

/**
 * Image, son ou police : seulement ce que le lecteur a extrait du livre (`blob:`), une donnée intégrée non
 * exécutable, ou un renvoi dans le même document.
 */
export function isSafeResource(raw: string): boolean {
  const url = normalizeUrl(raw);
  return url.startsWith('#') || /^blob:/i.test(url) || /^data:(image|audio|video|font)\//i.test(url);
}
