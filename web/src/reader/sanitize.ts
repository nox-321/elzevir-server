import { t } from '../i18n/language';
import { isRemovedAttribute, isRemovedElement, relativeFontSizes, XHTML_TYPE } from './content';
import { isSafeResource, neutralizeHref } from './links';

const XHTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
const SVG_TYPE = 'image/svg+xml';

/** Posée dans chaque document du livre, en plus de la politique héritée de la page du lecteur. */
const BOOK_POLICY = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src blob: 'unsafe-inline'",
  'img-src blob: data:',
  'font-src blob: data:',
  'media-src blob: data:',
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export interface CleanDocument {
  data: string;
  type: string;
}

/** Noms qui passent sans risque du HTML au XML (« o:p », fréquent dans les exports de Word, n'en est pas un). */
const PORTABLE_NAME = /^[A-Za-z_][\w.-]*$/;

interface SanitizeOptions {
  /** Fichier du fil de lecture : il devient toujours une page XHTML, même si c'est une image SVG. */
  isPage: boolean;
  /** Rend les tailles de texte réglables ; à éviter dans une mise en page fixe. */
  scaleFonts: boolean;
}

function parse(source: string, type: string): Document {
  const parser = new DOMParser();
  if (type !== 'text/html') {
    const doc = parser.parseFromString(source, type === SVG_TYPE ? SVG_TYPE : XHTML_TYPE);
    const root = doc.documentElement;
    if (!doc.querySelector('parsererror') && (root.namespaceURI === XHTML || root.namespaceURI === SVG)) return doc;
  }
  return parser.parseFromString(source, 'text/html');
}

function cleanAttributes(element: Element, scaleFonts: boolean): void {
  const name = element.localName.toLowerCase();
  for (const attribute of [...element.attributes]) {
    const { localName, value } = attribute;
    const attributeName = localName.toLowerCase();
    if (attribute.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
    if (isRemovedAttribute(attributeName) || attributeName === 'xmlns' || !PORTABLE_NAME.test(localName)) {
      element.removeAttributeNode(attribute);
    } else if (attributeName === 'href' && (name === 'a' || name === 'area')) {
      const href = neutralizeHref(value);
      if (href === null) element.removeAttributeNode(attribute);
      else attribute.value = href;
    } else if (['href', 'src', 'poster', 'data'].includes(attributeName)) {
      if (!isSafeResource(value)) element.removeAttributeNode(attribute);
    } else if (attributeName === 'srcset') {
      if (!value.split(',').every((candidate) => /^\s*blob:/i.test(candidate))) element.removeAttributeNode(attribute);
    } else if (attributeName === 'style' && scaleFonts) {
      attribute.value = relativeFontSizes(value);
    }
  }
}

function cleanTree(doc: Document, scaleFonts: boolean): void {
  const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_PROCESSING_INSTRUCTION | NodeFilter.SHOW_COMMENT);
  const removed: ChildNode[] = [];
  while (walker.nextNode()) removed.push(walker.currentNode as ChildNode);
  // Une instruction `xml-stylesheet` peut désigner une feuille XSLT, qui fabriquerait un document non nettoyé.
  removed.forEach((node) => node.remove());

  for (const element of [...doc.querySelectorAll('*')]) {
    const name = element.localName.toLowerCase();
    const isStylesheet = name === 'link' && /^\s*stylesheet\s*$/i.test(element.getAttribute('rel') ?? '');
    // `preconnect` et `dns-prefetch` échappent à toute politique de sécurité ; `http-equiv` peut rediriger.
    if (isRemovedElement(name) || (name === 'link' && !isStylesheet) || (name === 'meta' && element.hasAttribute('http-equiv'))) {
      element.remove();
      continue;
    }
    if (!PORTABLE_NAME.test(element.localName)) {
      const span = doc.createElementNS(XHTML, 'span');
      span.append(...element.childNodes);
      element.replaceWith(span);
      continue;
    }
    cleanAttributes(element, scaleFonts);
    if (name === 'style' && scaleFonts) element.textContent = relativeFontSizes(element.textContent ?? '');
  }
}

/** Document XHTML minimal, pour une image SVG du fil de lecture ou un fichier illisible. */
function emptyPage(): Document {
  return new DOMParser().parseFromString(`<html xmlns="${XHTML}"><head><title></title></head><body></body></html>`, XHTML_TYPE);
}

function serialize(doc: Document): string {
  return `<!DOCTYPE html>${new XMLSerializer().serializeToString(doc.documentElement)}`;
}

/** Caractères que le XML refuse : gardés, ils rendraient toute la page illisible. */
export function stripInvalidXml(source: string): string {
  // eslint-disable-next-line no-control-regex
  return source.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');
}

/**
 * Rend inerte un document (XHTML, HTML ou SVG) du livre : ni script, ni gestionnaire d'évènement, ni cadre, ni
 * formulaire, ni adresse extérieure. Les références sont déjà remplacées par des `blob:` à ce stade.
 *
 * Ce nettoyage s'ajoute aux politiques de sécurité, qui interdisent les scripts même s'il laissait passer un cas.
 */
export function sanitizeDocument(source: string, type: string, { isPage, scaleFonts }: SanitizeOptions): CleanDocument {
  let doc = parse(stripInvalidXml(source), type);
  cleanTree(doc, scaleFonts);

  if (doc.documentElement.namespaceURI === SVG) {
    if (!isPage) return { data: new XMLSerializer().serializeToString(doc.documentElement), type: SVG_TYPE };
    const page = emptyPage();
    page.body.append(page.importNode(doc.documentElement, true));
    doc = page;
  }

  const root = doc.documentElement;
  const head = doc.head ?? root.insertBefore(doc.createElementNS(XHTML, 'head'), root.firstChild);
  if (!doc.body) root.append(doc.createElementNS(XHTML, 'body'));
  const policy = doc.createElementNS(XHTML, 'meta');
  policy.setAttribute('http-equiv', 'Content-Security-Policy');
  policy.setAttribute('content', BOOK_POLICY);
  head.prepend(policy);

  // Toujours en XHTML : relu tel quel, sans les corrections du HTML qui peuvent faire réapparaître une balise.
  const data = serialize(doc);
  const reread = new DOMParser().parseFromString(data, XHTML_TYPE);
  return { data: reread.querySelector('parsererror') ? messagePage(t('reader.unreadablePart')) : data, type: XHTML_TYPE };
}

/** Page affichée à la place d'un fichier absent ou illisible. */
export function messagePage(message: string): string {
  const page = emptyPage();
  const text = page.createElementNS(XHTML, 'p');
  text.textContent = message;
  page.body.append(text);
  return serialize(page);
}
