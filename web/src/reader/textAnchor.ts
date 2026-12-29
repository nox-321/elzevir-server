/**
 * Repère par le texte : le texte du début de page, seul langage commun au navigateur et à KOReader. Contrat : `docs/COMPANION.md`,
 * « Resuming an EPUB ». Ne dépend que du DOM : utilisable sur le document d'origine comme sur le document affiché.
 */
import { isRemovedElement } from './content';

/** Longueur du texte gardé avec une position, une fois normalisé. */
export const ANCHOR_LENGTH = 200;
/** En deçà, deux textes identiques ne prouvent rien. */
export const MIN_ANCHOR_LENGTH = 24;
/** Limite du serveur ; seul un texte criblé de césures invisibles l'atteint. */
const MAX_SENT_LENGTH = 1_000;
/** Un texte plus court, unique dans un chapitre, peut encore l'être par hasard. */
const MIN_UNIQUE_LENGTH = 12;

const IGNORED = /[\s\u00ad\u200b-\u200d\u2060\ufeff]/;
const REPLACED: Record<string, string> = Object.fromEntries(
  [["‘’‛′ʼ", "'"], ['“”„‟«»″', '"'], ['‐‑‒–—―', '-'], ['…', '...']].flatMap(([from, to]) => [...from!].map((char) => [char, to!])),
);

function normalizeUnit(char: string): string {
  return IGNORED.test(char) ? '' : (REPLACED[char] ?? char);
}

/** Texte comparable d'un côté à l'autre : sans espaces ni caractères invisibles, apostrophes, guillemets et tirets unifiés. */
export function normalizeText(raw: string): string {
  let text = '';
  for (let i = 0; i < raw.length; i += 1) text += normalizeUnit(raw[i]!);
  return text;
}

/** Le plus court, assez long pour être probant, est le début de l'autre. Attend des textes normalisés. */
export function textsAgree(a: string, b: string): boolean {
  const length = Math.min(a.length, b.length, ANCHOR_LENGTH);
  return length >= MIN_ANCHOR_LENGTH && a.slice(0, length) === b.slice(0, length);
}

/** Position dans un document : `offset` est compté dans le texte brut du nœud, comme pour un `Range`. */
export interface TextPoint {
  node: Text;
  offset: number;
}

/** `rt` et `rp` : KOReader ne compte pas les lectures des idéogrammes dans le texte. */
const HIDDEN = new Set(['style', 'title', 'head', 'rt', 'rtc', 'rp']);

/** Contenu hors du texte : retiré avant affichage, ou jamais affiché. */
function isHidden(element: Element): boolean {
  const name = element.localName.toLowerCase();
  return HIDDEN.has(name) || isRemovedElement(name);
}

/** crengine rend une variable d'une lettre par son italique mathématique (`<mi>x</mi>` devient `𝑥`). */
function mathItalic(element: Element | null, data: string): string {
  const letter = data.trim();
  if (element?.localName !== 'mi' || !/^[A-Za-zα-ω]$/.test(letter)) return data;
  if (letter === 'h') return '\u210e';
  const code = letter.charCodeAt(0);
  return String.fromCodePoint(code >= 0x3b1 ? 0x1d6fc + code - 0x3b1 : code >= 97 ? 0x1d44e + code - 97 : 0x1d434 + code - 65);
}

/** Décalage qui suit ce caractère, d'une ou deux unités. */
function afterCharacter({ node, offset }: TextPoint): number {
  const isPair = /[\ud800-\udbff]/.test(node.data[offset] ?? '') && /[\udc00-\udfff]/.test(node.data[offset + 1] ?? '');
  return Math.min(offset + (isPair ? 2 : 1), node.data.length);
}

/** Un retour à la ligne (`<br>`) ou un nœud de blancs sépare ces deux textes du même paragraphe. */
function hasBlankBetween(before: Text, after: Text): boolean {
  let node: Node | null = before;
  while (node && node !== after) {
    node = node.firstChild ?? node.nextSibling ?? nextAfter(node);
    if (node === after) return false;
    if (node && ((node.nodeType === 3 && /^\s+$/.test((node as Text).data)) || (node as Element).localName === 'br')) return true;
  }
  return false;
}

function nextAfter(node: Node): Node | null {
  let current: Node | null = node.parentNode;
  while (current && !current.nextSibling) current = current.parentNode;
  return current?.nextSibling ?? null;
}

/** Texte normalisé d'un document, et passage d'un caractère de ce texte à sa place dans le document. */
export class DocumentText {
  readonly text: string;
  private readonly nodes: Text[] = [];
  /** Place, dans `text`, du premier caractère de chaque nœud. */
  private readonly starts: number[] = [];

  /**
   * `skips` écarte d'autres éléments (cachés par la feuille de style, par exemple). Sans lui, un document et sa version nettoyée ont
   * exactement le même texte : un numéro de caractère passe de l'un à l'autre.
   */
  constructor(readonly body: Element, skips?: (element: Element) => boolean) {
    const parts: string[] = [];
    let length = 0;
    const visit = (parent: Element): void => {
      for (let child = parent.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1) {
          if (!isHidden(child as Element) && !skips?.(child as Element)) visit(child as Element);
        } else if (child.nodeType === 3 || child.nodeType === 4) {
          const text = normalizeText(mathItalic(child.parentElement, (child as Text).data));
          if (!text) continue;
          this.nodes.push(child as Text);
          this.starts.push(length);
          parts.push(text);
          length += text.length;
        }
      }
    };
    visit(body);
    this.text = parts.join('');
  }

  /** Emplacement du caractère `index` ; `null` au-delà de la fin. */
  pointAt(index: number): TextPoint | null {
    if (index < 0 || index >= this.text.length) return null;
    let low = 0;
    let high = this.nodes.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle]! <= index) low = middle;
      else high = middle - 1;
    }
    const node = this.nodes[low]!;
    let position = this.starts[low]!;
    for (let offset = 0; offset < node.data.length; offset += 1) {
      position += normalizeUnit(node.data[offset]!).length;
      if (position > index) return { node, offset };
    }
    // Seconde moitié d'une variable mathématique, qui n'a qu'un caractère dans le document.
    return { node, offset: 0 };
  }

  /** Premier caractère du texte à partir de cette frontière (au sens d'un `Range`). */
  indexAt(container: Node, offset: number): number {
    const inText = container.nodeType === 3 || container.nodeType === 4;
    if (inText) {
      const at = this.nodes.indexOf(container as Text);
      if (at >= 0) return this.starts[at]! + normalizeText((container as Text).data.slice(0, offset)).length;
    }
    // Premier nœud de texte qui n'est pas avant la frontière.
    const next = inText ? container : (container.childNodes[offset] ?? null);
    for (const [i, node] of this.nodes.entries()) {
      const reached = next
        ? next === node || next.contains(node) || (next.compareDocumentPosition(node) & 4) !== 0
        : (container.compareDocumentPosition(node) & 4) !== 0 && !container.contains(node);
      if (reached) return this.starts[i]!;
    }
    return this.text.length;
  }

  /** Passage du caractère `start` au caractère `end`, exclu. */
  rangeBetween(start: number, end: number): Range | null {
    const from = this.pointAt(start);
    const last = this.pointAt(end - 1);
    if (!from || !last || end <= start) return null;
    const range = this.body.ownerDocument.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(last.node, afterCharacter(last));
    return range;
  }

  /** Texte lisible de ce passage : blancs réduits, une ligne par paragraphe. */
  readable(start: number, end: number, isInline: (element: Element) => boolean): string {
    const from = this.pointAt(start);
    const last = this.pointAt(end - 1);
    if (!from || !last || end <= start) return '';
    const blockOf = (node: Text): Element | null => {
      let element = node.parentElement;
      while (element && element !== this.body && isInline(element)) element = element.parentElement;
      return element;
    };
    let text = '';
    let block: Element | null = null;
    for (let i = this.nodes.indexOf(from.node); i <= this.nodes.indexOf(last.node); i += 1) {
      const node = this.nodes[i]!;
      const isLast = node === last.node;
      const data = node.data.slice(node === from.node ? from.offset : 0, isLast ? afterCharacter(last) : undefined);
      const part = mathItalic(node.parentElement, data).replace(/\s+/g, ' ');
      const next = blockOf(node);
      if (block && next !== block) text = `${text.trimEnd()}\n${part.trimStart()}`;
      else {
        // Un blanc entre deux éléments en ligne est un nœud à lui seul, absent de `nodes` ; `<br>` en vaut un aussi.
        const previous = i > 0 ? this.nodes[i - 1]! : null;
        const isApart = text !== '' && previous !== null && !/\s$/.test(text) && !/^\s/.test(part) && hasBlankBetween(previous, node);
        text += isApart ? ` ${part}` : part;
      }
      block = next;
    }
    return text.trim();
  }

  /** Début normalisé d'une page. */
  slice(index: number): string {
    return this.text.slice(index, index + ANCHOR_LENGTH);
  }
}

/**
 * Début de page à envoyer, tel qu'il est dans le livre, avec ses espaces : du caractère `index` du premier texte, en continuant sur les
 * suivants, `ANCHOR_LENGTH` caractères une fois normalisé.
 */
export function pageText(texts: readonly DocumentText[], index: number, isInline: (element: Element) => boolean): string {
  const parts: string[] = [];
  let missing = ANCHOR_LENGTH;
  let start = index;
  for (const document of texts) {
    if (missing <= 0) break;
    const end = Math.min(start + missing, document.text.length);
    const part = document.readable(start, end, isInline);
    if (part) parts.push(part);
    missing -= Math.max(end - start, 0);
    start = 0;
  }
  return parts.join('\n').slice(0, MAX_SENT_LENGTH);
}

/** Endroit d'un livre : fichier du fil de lecture (à partir de 0) et caractère de son `DocumentText`. */
export interface TextPlace {
  section: number;
  index: number;
}

interface Hint {
  /** Fichier où le texte est attendu. */
  section: number | null;
  /** Caractère attendu dans ce fichier. */
  index: number | null;
  /** Part du livre, de 0 à 1 : départage des passages identiques hors du fichier attendu. */
  percentage: number;
}

/**
 * Extraits essayés, du plus sûr au plus tolérant : le texte entier, puis des morceaux, car un élément caché d'un seul côté (numéro de
 * page, appel de note) coupe la suite.
 */
function excerpts(needle: string): Array<{ text: string; skipped: number }> {
  const list = [{ text: needle, skipped: 0 }];
  if (needle.length > 100) list.push({ text: needle.slice(0, 100), skipped: 0 });
  for (let skipped = 0; skipped + 50 < needle.length; skipped += 25) list.push({ text: needle.slice(skipped, skipped + 50), skipped });
  return list;
}

/**
 * Où commence `quote` (normalisé) dans ce texte. `near` : caractère où on l'attend ; sans lui, le passage doit être assez long, ou unique,
 * pour ne pas en montrer un autre.
 */
export function findQuote(text: string, quote: string, near: number | null, isSectionKnown: boolean): number | null {
  if (quote === '') return null;
  if (near !== null && text.startsWith(quote, near)) return near;
  const found = occurrences(text, quote);
  const [first] = found;
  if (first === undefined) return null;
  if (near !== null) return found.reduce((best, at) => (Math.abs(at - near) < Math.abs(best - near) ? at : best), first);
  if (isSectionKnown || quote.length >= MIN_ANCHOR_LENGTH) return first;
  return found.length === 1 && quote.length >= MIN_UNIQUE_LENGTH ? first : null;
}

function occurrences(text: string, excerpt: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(excerpt); at >= 0; at = text.indexOf(excerpt, at + 1)) found.push(at);
  return found;
}

/**
 * Cherche le début de page `raw` dans le livre : d'abord dans le fichier attendu, puis dans les autres. Entre plusieurs passages
 * identiques, le plus proche de l'endroit attendu. `null` si rien n'est sûr. `load` donne le texte d'un fichier ; `sizes`, leur poids.
 */
export async function findText(
  raw: string,
  hint: Hint,
  sizes: readonly number[],
  load: (section: number) => Promise<DocumentText | null>,
): Promise<TextPlace | null> {
  const needle = normalizeText(raw).slice(0, ANCHOR_LENGTH);
  if (needle.length < MIN_ANCHOR_LENGTH) return null;
  const tries = excerpts(needle);

  const expected = hint.section === null ? null : await load(hint.section);
  if (expected && hint.section !== null) {
    for (const { text, skipped } of tries) {
      const found = occurrences(expected.text, text).map((at) => Math.max(0, at - skipped));
      const [first, ...others] = found;
      if (first === undefined) continue;
      const near = hint.index;
      const index = near === null ? first : others.reduce((best, at) => (Math.abs(at - near) < Math.abs(best - near) ? at : best), first);
      return { section: hint.section, index };
    }
  }

  const total = sizes.reduce((sum, size) => sum + size, 0) || 1;
  const starts = sizes.map((_, i) => sizes.slice(0, i).reduce((sum, size) => sum + size, 0) / total);
  const distance = (section: number): number => {
    const from = starts[section]!;
    const to = from + sizes[section]! / total;
    return Math.max(from - hint.percentage, hint.percentage - to, 0);
  };
  const order = sizes.map((_, i) => i).filter((i) => i !== hint.section).sort((a, b) => distance(a) - distance(b));
  /** Meilleur passage pour chaque sorte d'extrait. */
  const best: Array<{ place: TextPlace; gap: number } | undefined> = [];
  for (const section of order) {
    if (best[0] && best[0].gap <= distance(section)) break;
    const doc = await load(section);
    if (!doc) continue;
    for (const [rank, { text, skipped }] of tries.entries()) {
      for (const at of occurrences(doc.text, text)) {
        const index = Math.max(0, at - skipped);
        const gap = Math.abs(starts[section]! + ((index / doc.text.length) * sizes[section]!) / total - hint.percentage);
        if (!best[rank] || gap < best[rank].gap) best[rank] = { place: { section, index }, gap };
      }
      if (best[rank]) break;
    }
  }
  return best.find((found) => found !== undefined)?.place ?? null;
}
