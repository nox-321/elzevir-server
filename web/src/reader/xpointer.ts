/**
 * Positions de KOReader (XPointer de crengine) dans un document d'EPUB, et retour. S'emploie sur le document **d'origine** : le
 * nettoyage en retire des éléments et des commentaires, qui comptent dans les numéros.
 *
 * Ce que crengine garde du texte (morceaux séparés par les commentaires, blancs réduits, blanc de tête d'un bloc ignoré) a été
 * relevé dans Readest, `apps/readest-app/src/utils/xcfi.ts` (https://github.com/readest/readest, AGPL-3.0), puis vérifié avec
 * KOReader 2026.07.1.
 */
import type { TextPoint } from './textAnchor';

const BLANK = /^[ \t\n\r\f]*$/;
const isBlank = (char: string | undefined): boolean => char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';

/** Éléments dont le texte garde ses blancs, dans la feuille de style de base de crengine. */
const PREFORMATTED = new Set(['pre', 'code', 'listing', 'plaintext', 'xmp', 'textarea']);
/** Éléments en ligne : partout ailleurs, un blanc de tête est ignoré. */
export const INLINE = new Set([
  'a', 'abbr', 'acronym', 'b', 'bdi', 'bdo', 'big', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'label', 'mark', 'nobr',
  'q', 'rb', 'rbc', 'rp', 'rt', 'rtc', 'ruby', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'tt', 'u', 'var', 'wbr',
]);

const nameOf = (element: Element): string => element.localName.toLowerCase();

function isPreformatted(element: Element): boolean {
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (PREFORMATTED.has(nameOf(current))) return true;
  }
  return false;
}

/**
 * Au-delà, crengine coupe un texte en morceaux de 8 192 caractères comptés dans le fichier, où une entité (`&nbsp;`) en vaut plusieurs :
 * la coupure ne se déduit pas du document. Une tabulation d'un texte préformaté devient, elle, un nombre variable d'espaces.
 */
const MAX_RUN = 6_000;

function isPredictable(run: Text[], preformatted: boolean): boolean {
  let length = 0;
  for (const { data } of run) {
    if (preformatted && data.includes('\t')) return false;
    length += data.length;
  }
  return length <= MAX_RUN;
}

/** Textes d'un élément tels que crengine les sépare. */
function textRuns(element: Element): Text[][] {
  const runs: Text[][] = [];
  let run: Text[] | null = null;
  let leading = true;
  const keepsBlank = isPreformatted(element) || INLINE.has(nameOf(element));
  const close = (): void => {
    if (run && !(leading && runs.length === 0 && !keepsBlank && run.every(({ data }) => BLANK.test(data)))) runs.push(run);
    run = null;
  };
  for (let child = element.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3) {
      if ((child as Text).data) (run ??= []).push(child as Text);
    } else if (child.nodeType === 4) {
      close();
      run = [child as Text];
      close();
    } else {
      close();
      if (child.nodeType === 1) leading = false;
    }
  }
  close();
  return runs;
}

/** Longueur, comptée par crengine (caractères Unicode, blancs réduits), des `offset` premières unités de `text`. */
function toDeviceOffset(text: string, offset: number, preformatted: boolean): number {
  let count = 0;
  for (let i = 0; i < offset; i += 1) {
    const lowSurrogate = /[\udc00-\udfff]/.test(text[i]!) && i > 0;
    if (!lowSurrogate && (preformatted || !(isBlank(text[i]) && isBlank(text[i - 1])))) count += 1;
  }
  return count;
}

function fromDeviceOffset(text: string, target: number, preformatted: boolean): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const lowSurrogate = /[\udc00-\udfff]/.test(text[i]!) && i > 0;
    if (lowSurrogate || (!preformatted && isBlank(text[i]) && isBlank(text[i - 1]))) continue;
    if (count === target) return i;
    count += 1;
  }
  return text.length;
}

/** `[n]` n'est écrit que s'il y a plusieurs frères du même nom. */
function step(element: Element): string {
  const name = nameOf(element);
  let index = 1;
  let total = 1;
  for (let sibling = element.previousElementSibling; sibling; sibling = sibling.previousElementSibling) if (nameOf(sibling) === name) index += 1;
  total = index;
  for (let sibling = element.nextElementSibling; sibling && total === index; sibling = sibling.nextElementSibling) if (nameOf(sibling) === name) total += 1;
  return total > 1 ? `${name}[${index}]` : name;
}

/** `fragment` : numéro du fichier dans le fil de lecture, à partir de 1 ; `fragments` : leur nombre. */
export function toXPointer({ node, offset }: TextPoint, fragment: number, fragments: number): string | null {
  const parent = node.parentElement;
  const body = node.ownerDocument.body;
  // crengine refait l'arbre des formules : leurs chemins ne se déduisent pas du document.
  if (!parent || !body?.contains(parent) || parent.closest('math')) return null;
  const runs = textRuns(parent);
  const index = runs.findIndex((run) => run.includes(node));
  if (index < 0 || !runs.every((run) => isPredictable(run, isPreformatted(parent)))) return null;
  const run = runs[index]!;
  const before = run.slice(0, run.indexOf(node)).map(({ data }) => data).join('');
  const text = run.map(({ data }) => data).join('');
  const steps = [`text()${runs.length > 1 ? `[${index + 1}]` : ''}.${toDeviceOffset(text, before.length + offset, isPreformatted(parent))}`];
  for (let element = parent; element !== body; element = element.parentElement!) steps.unshift(step(element));
  return ['/body', `DocFragment${fragments > 1 ? `[${fragment}]` : ''}`, 'body', ...steps].join('/');
}

export interface ParsedXPointer {
  /** Numéro du fichier dans le fil de lecture, à partir de 1. */
  fragment: number;
  /** Chemin dans le corps du document. */
  path: string;
}

export function parseXPointer(xpointer: string): ParsedXPointer | null {
  const match = /^\/body(?:\[1\])?\/DocFragment(?:\[(\d{1,5})\])?(?:\/body(?:\[1\])?((?:\/.*)?|\.\d+)|\.\d+)?$/.exec(xpointer);
  return match && { fragment: Number(match[1] ?? 1), path: match[2] ?? '' };
}

/** Frontière désignée dans `body`, à donner à un `Range` ; `null` si le chemin ne mène nulle part. */
export function resolveXPointer(body: Element, path: string): { container: Node; offset: number } | null {
  const steps = path.split('/').filter(Boolean);
  let element = body;
  for (const [i, raw] of steps.entries()) {
    const match = /^([^[\].]+(?:\(\))?)(?:\[(\d{1,6})\])?(?:\.(\d{1,7}))?$/.exec(raw);
    if (!match) return null;
    const [, name, number, offset] = match;
    const index = Number(number ?? 1) - 1;
    if (name === 'text()') {
      if (i !== steps.length - 1) return null;
      const runs = textRuns(element);
      const run = runs[index];
      if (!run || !runs.every((other) => isPredictable(other, isPreformatted(element)))) return null;
      let rest = fromDeviceOffset(run.map(({ data }) => data).join(''), Number(offset ?? 0), isPreformatted(element));
      for (const node of run) {
        if (rest < node.data.length || node === run.at(-1)) return { container: node, offset: Math.min(rest, node.data.length) };
        rest -= node.data.length;
      }
      return null;
    }
    const child = [...element.children].filter((candidate) => nameOf(candidate) === name!.toLowerCase())[index];
    if (!child) return null;
    element = child;
    // `/p[3].1` : après le premier enfant de l'élément.
    if (offset !== undefined) return i === steps.length - 1 ? { container: element, offset: Math.min(Number(offset), element.childNodes.length) } : null;
  }
  return { container: element, offset: 0 };
}
