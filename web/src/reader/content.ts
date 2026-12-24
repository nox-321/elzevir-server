/**
 * Règles appliquées aux fichiers d'un EPUB avant affichage. Fonctions pures ; le nettoyage du document lui-même est
 * dans `sanitize.ts`.
 */

export const XHTML_TYPE = 'application/xhtml+xml';

const DOCUMENT_TYPES = [XHTML_TYPE, 'text/html', 'image/svg+xml'];
const PASSIVE_TYPE = /^(image|audio|video|font)\/[\w.+-]+$|^application\/(font-[\w-]+|x-font[\w-]*|vnd\.ms-opentype)$/;

/** Balises retirées avec leur contenu, quel que soit leur espace de noms. */
const REMOVED_ELEMENTS = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal', 'fencedframe', 'base', 'template',
  // SVG : `handler` et `listener` portent du code, les animations peuvent réécrire un lien.
  'handler', 'listener', 'set', 'animate', 'animatemotion', 'animatetransform', 'discard',
]);

/** Attributs qui déclenchent une requête, un envoi, une navigation ou une lecture, sans utilité pour lire. */
const REMOVED_ATTRIBUTES = new Set([
  'action', 'formaction', 'ping', 'manifest', 'codebase', 'archive', 'srcdoc', 'background', 'lowsrc', 'dynsrc',
  'profile', 'longdesc', 'attributionsrc', 'target', 'download', 'autofocus', 'autoplay', 'nonce', 'http-equiv',
]);

/**
 * Type sous lequel le navigateur recevra un fichier du livre. Le manifeste est écrit par l'auteur de l'EPUB : un type
 * inconnu devient une donnée brute, ou du XHTML (donc nettoyé) pour un fichier du fil de lecture.
 */
export function safeMediaType(declared: string | null, inSpine: boolean): string {
  const type = (declared ?? '').split(';')[0]!.trim().toLowerCase();
  if (DOCUMENT_TYPES.includes(type) || PASSIVE_TYPE.test(type)) return type;
  if (inSpine) return XHTML_TYPE;
  return type === 'text/css' ? type : 'application/octet-stream';
}

export function isRemovedElement(localName: string): boolean {
  return REMOVED_ELEMENTS.has(localName.toLowerCase());
}

export function isRemovedAttribute(localName: string): boolean {
  const name = localName.toLowerCase();
  return name.startsWith('on') || REMOVED_ATTRIBUTES.has(name);
}

/** Tailles de texte absolues en tailles relatives : le réglage du lecteur s'applique alors partout. */
export function relativeFontSizes(css: string): string {
  return css.replace(/(font-size\s*:\s*)(\d*\.?\d+)(px|pt)\b/gi, (_match, property: string, size: string, unit: string) => {
    const rem = Number(size) / (unit.toLowerCase() === 'pt' ? 12 : 16);
    return `${property}${Number(rem.toFixed(3))}rem`;
  });
}

/** Texte d'un fichier XML, HTML ou CSS, dans l'encodage qu'il annonce (UTF-8 à défaut). */
export function decodeText(bytes: Uint8Array): string {
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  const declared =
    bom ??
    /^\s*<\?xml[^>]*\sencoding\s*=\s*["']([\w-]+)["']/i.exec(head)?.[1] ??
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ??
    /^@charset "([\w-]+)"/i.exec(head)?.[1] ??
    'utf-8';
  // Annoncé en UTF-16 mais lisible comme de l'ASCII : l'annonce est fausse.
  const label = bom === null && /^utf-?16/i.test(declared) ? 'utf-8' : declared;
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const FONT_OBFUSCATION = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];

/** `META-INF/encryption.xml` annonce autre chose que des polices brouillées : le livre est verrouillé (DRM). */
export function isProtected(encryptionXml: string | null): boolean {
  if (encryptionXml === null) return false;
  const methods = encryptionXml.matchAll(/<(?:[\w-]+:)?EncryptionMethod\b[^>]*\sAlgorithm\s*=\s*["']([^"']*)["']/g);
  return [...methods].some(([, algorithm]) => !FONT_OBFUSCATION.includes(algorithm ?? ''));
}
