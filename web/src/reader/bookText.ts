import type { EPUB } from '@foliate/epub.js';
import type { DeviceAnchor, PlacedHighlight } from '../api';
import { stripInvalidXml } from './sanitize';
import { ANCHOR_LENGTH, DocumentText, findQuote, findText, normalizeText, pageText, textsAgree, type TextPlace } from './textAnchor';
import { INLINE, parseXPointer, resolveXPointer, toXPointer } from './xpointer';

/** Position donnée par une liseuse. `text` : début de sa page ; `null` si elle ne l'a pas envoyé (sans module, ou module ancien). */
export interface DevicePosition {
  progress: string;
  text: string | null;
  percentage: number;
}

/** Passage choisi par le lecteur, prêt à être surligné. */
export interface Passage {
  range: Range;
  text: string;
  /** Fichier du fil de lecture, à partir de 1, et part de ce fichier. */
  section: number;
  fraction: number;
  pos0: string | null;
  pos1: string | null;
}

interface Original {
  text: DocumentText;
  /** Lu comme du XML valide : seul cas où KOReader y voit le même arbre. */
  isXml: boolean;
}

const isInline = (element: Element): boolean => INLINE.has(element.localName.toLowerCase());

/** Sans texte pour le confirmer, un XPointer converti ne doit pas s'écarter plus que cela du pourcentage. */
const MAX_GAP = 0.1;

/**
 * Textes du livre d'origine, avant nettoyage, pour passer d'une position du navigateur à une position de KOReader et retour. Les
 * documents sont lus sans être affichés : `DOMParser` n'exécute rien et ne demande aucune ressource.
 */
export class BookText {
  private readonly originals = new Map<number, Promise<Original | null>>();
  private readonly ready = new Map<number, Original | null>();
  private readonly rendered = new WeakMap<Document, { all: DocumentText; visible: DocumentText }>();
  private readonly sizes: number[];

  constructor(
    private readonly sections: EPUB['sections'],
    private readonly readText: (name: string) => Promise<string | null>,
  ) {
    this.sizes = sections.map(({ linear, size }) => (linear !== 'no' && size > 0 ? size : 0));
  }

  /** Texte d'origine d'un fichier du fil de lecture ; `null` s'il est illisible. */
  load(section: number): Promise<Original | null> {
    let loading = this.originals.get(section);
    if (!loading) {
      loading = this.read(section).catch(() => null);
      this.originals.set(section, loading);
      void loading.then((original) => this.ready.set(section, original));
    }
    return loading;
  }

  private async read(section: number): Promise<Original | null> {
    const id = this.sections[section]?.id;
    const source = id === undefined ? null : await this.readText(id);
    if (source === null) return null;
    const parser = new DOMParser();
    let doc = parser.parseFromString(stripInvalidXml(source), 'application/xhtml+xml');
    const isXml = !doc.querySelector('parsererror');
    if (!isXml) doc = parser.parseFromString(source, 'text/html');
    return doc.body ? { text: new DocumentText(doc.body), isXml } : null;
  }

  private textOf(doc: Document): { all: DocumentText; visible: DocumentText } {
    let texts = this.rendered.get(doc);
    if (!texts) {
      const view = doc.defaultView;
      const all = new DocumentText(doc.body);
      texts = { all, visible: new DocumentText(doc.body, (element) => view?.getComputedStyle(element).display === 'none') };
      this.rendered.set(doc, texts);
    }
    return texts;
  }

  /**
   * Repère à envoyer pour la page dont `range` est la partie visible. `null` tant que le document d'origine n'est pas lu (`load`), ou
   * s'il ne correspond pas à celui qui est affiché.
   */
  anchorOf(section: number, range: Range): DeviceAnchor | null {
    const original = this.ready.get(section);
    const doc = range.startContainer.ownerDocument;
    if (!original || !doc) return null;
    const { all, visible } = this.textOf(doc);
    if (all.text !== original.text.text) return null;
    const from = visible.indexAt(range.startContainer, range.startOffset);
    const start = visible.pointAt(from);
    if (!start) return null;
    const texts = [visible];
    let length = visible.text.length - from;
    for (let next = section + 1; length < ANCHOR_LENGTH && next < this.sections.length && this.ready.has(next); next += 1) {
      const following = this.ready.get(next)?.text;
      if (following) texts.push(following);
      length += following?.text.length ?? 0;
    }
    const index = all.indexAt(start.node, start.offset);
    const point = original.text.pointAt(index);
    return {
      xpointer: point && original.isXml ? this.certainXPointer(original, point, index, section) : null,
      text: pageText(texts, from, isInline),
      fragment: section + 1,
      fragment_progress: index / all.text.length,
    };
  }

  /** Le chemin n'est donné que si sa lecture ramène au même caractère. */
  private certainXPointer(original: Original, point: Parameters<typeof toXPointer>[0], index: number, section: number): string | null {
    const xpointer = toXPointer(point, section + 1, this.sections.length);
    const path = xpointer === null ? null : parseXPointer(xpointer);
    const back = path && resolveXPointer(point.node.ownerDocument.body, path.path);
    return back && original.text.indexAt(back.container, back.offset) === index ? xpointer : null;
  }

  /** Passage choisi dans le document affiché : son texte, et ses positions pour KOReader si elles sont certaines. `null` : aucun texte. */
  async passageOf(section: number, range: Range): Promise<Passage | null> {
    const doc = range.startContainer.ownerDocument;
    if (!doc) return null;
    const { all, visible } = this.textOf(doc);
    const [start, end] = [visible.indexAt(range.startContainer, range.startOffset), visible.indexAt(range.endContainer, range.endOffset)];
    const exact = visible.rangeBetween(start, end);
    if (!exact) return null;
    const [from, to] = [all.indexAt(exact.startContainer, exact.startOffset), all.indexAt(exact.endContainer, exact.endOffset)];
    const original = await this.load(section);
    let [pos0, pos1]: Array<string | null> = [null, null];
    if (original?.isXml && original.text.text === all.text) {
      const place = original.text.rangeBetween(from, to);
      const first = original.text.pointAt(from);
      if (place && first) {
        pos0 = this.certainXPointer(original, first, from, section);
        pos1 = this.certainXPointer(original, { node: place.endContainer as Text, offset: place.endOffset }, to, section);
      }
    }
    return {
      range: exact,
      text: visible.readable(start, end, isInline),
      section: section + 1,
      fraction: all.text.length > 0 ? from / all.text.length : 0,
      ...(pos0 !== null && pos1 !== null ? { pos0, pos1 } : { pos0: null, pos1: null }),
    };
  }

  /**
   * Place d'un surlignage dans le document affiché ; `null` s'il n'y est pas. Une position n'est crue que si le texte s'y trouve ; sinon il
   * est cherché dans le chapitre. `atCfi` : passage que désigne son CFI, s'il est dans ce fichier.
   */
  highlightIn(section: number, doc: Document, item: PlacedHighlight, atCfi: Range | null): Range | null {
    if (item.text === null) return null;
    const { all, visible } = this.textOf(doc);
    const original = this.ready.get(section);
    const toVisible = (index: number): number | null => {
      const point = all.pointAt(index);
      return point && visible.indexAt(point.node, point.offset);
    };
    const inOriginal = (pointer: string | null): number | null => {
      const parsed = pointer === null ? null : parseXPointer(pointer);
      if (!parsed || !original?.isXml || original.text.text !== all.text) return null;
      if (parsed.fragment !== section + 1) return parsed.fragment > section + 1 ? all.text.length : null;
      const at = resolveXPointer(original.text.body, parsed.path);
      return at && original.text.indexAt(at.container, at.offset);
    };
    const fragment = item.pos0 === null ? null : (parseXPointer(item.pos0)?.fragment ?? null);
    if (!atCfi && fragment !== null && fragment !== section + 1) return null;
    const from = inOriginal(item.pos0);
    const near = atCfi ? visible.indexAt(atCfi.startContainer, atCfi.startOffset) : from === null ? null : toVisible(from);
    const quote = normalizeText(item.text);
    const start = findQuote(visible.text, quote, near, fragment !== null);
    if (start !== null) return visible.rangeBetween(start, start + quote.length);
    // KOReader n'a pas vu tout à fait le même texte : ses deux positions suffisent.
    const to = inOriginal(item.pos1);
    return from !== null && to !== null && to > from ? all.rangeBetween(from, to) : null;
  }

  /** Où mène un XPointer dans le document affiché. */
  pointIn(section: number, doc: Document, pointer: string | null): Range | null {
    const parsed = pointer === null ? null : parseXPointer(pointer);
    const original = this.ready.get(section);
    const { all } = this.textOf(doc);
    if (parsed?.fragment !== section + 1 || !original?.isXml || original.text.text !== all.text) return null;
    const at = resolveXPointer(original.text.body, parsed.path);
    return at && this.rangeAt(doc, original.text.indexAt(at.container, at.offset));
  }

  /** Fichier où chercher un surlignage dont on n'a que le texte. */
  async sectionOf(text: string): Promise<number | null> {
    return (await findText(text, { section: null, index: null, percentage: 0 }, this.sizes, async (other) => (await this.load(other))?.text ?? null))?.section ?? null;
  }

  /** Endroit du livre où en est la liseuse ; `null` si rien n'est sûr : le pourcentage reste alors le seul repère. */
  async locate({ progress, text, percentage }: DevicePosition): Promise<TextPlace | null> {
    const parsed = parseXPointer(progress);
    const section = parsed && this.sections[parsed.fragment - 1] ? parsed.fragment - 1 : null;
    const original = section === null ? null : await this.load(section);
    let index: number | null = null;
    if (parsed && original?.isXml) {
      const at = resolveXPointer(original.text.body, parsed.path);
      if (at) index = original.text.indexAt(at.container, at.offset);
    }
    if (section !== null && original && index !== null) {
      if (text === null) return this.gap({ section, index }, original, percentage) <= MAX_GAP ? { section, index } : null;
      if (textsAgree(await this.textFrom(section, index), normalizeText(text))) return { section, index };
    }
    if (text === null) return null;
    return findText(text, { section, index, percentage }, this.sizes, async (other) => (await this.load(other))?.text ?? null);
  }

  /** Repère d'un `Range` d'un caractère, dans le document affiché. */
  rangeAt(doc: Document, index: number): Range | null {
    const point = this.textOf(doc).all.pointAt(index);
    if (!point) return null;
    const range = doc.createRange();
    range.setStart(point.node, point.offset);
    range.setEnd(point.node, Math.min(point.offset + 1, point.node.data.length));
    return range;
  }

  private async textFrom(section: number, index: number): Promise<string> {
    let text = (await this.load(section))?.text.slice(index) ?? '';
    for (let next = section + 1; text.length < ANCHOR_LENGTH && next < this.sections.length; next += 1) {
      text += (await this.load(next))?.text.slice(0) ?? '';
    }
    return text;
  }

  private gap({ section, index }: TextPlace, original: Original, percentage: number): number {
    const total = this.sizes.reduce((sum, size) => sum + size, 0) || 1;
    const before = this.sizes.slice(0, section).reduce((sum, size) => sum + size, 0);
    return Math.abs((before + (index / (original.text.text.length || 1)) * this.sizes[section]!) / total - percentage);
  }
}
