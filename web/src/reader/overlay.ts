import type { ResolvedTheme } from '../theme';
import { highlightHex } from './highlightColors';

export interface Mark {
  id: string;
  range: Range;
  color: string | null;
  /** Trait de KOReader : `lighten` (surligné) sinon `underscore`, `strikeout`, `invert`. */
  drawer: string | null;
}

/** Un appui entre deux lignes surlignées vaut pour elles. */
const LINE_GAP = 5;
const SVG = 'http://www.w3.org/2000/svg';

/** Lignes de texte de `range`. Un nœud à la fois : `getClientRects` donnerait aussi le cadre des éléments entiers. */
function linesOf(range: Range): DOMRect[] {
  const doc = range.startContainer.ownerDocument!;
  const root = range.commonAncestorContainer;
  const nodes: Node[] = [];
  if (root.nodeType === 3) nodes.push(root);
  else {
    const walker = doc.createTreeWalker(root, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (range.intersectsNode(node)) nodes.push(node);
  }
  return nodes.flatMap((node) => {
    const part = doc.createRange();
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    return [...part.getClientRects()].filter(({ width, height }) => width > 0 && height > 0);
  });
}

/** Surlignages posés par-dessus un fichier du livre, sans toucher à son contenu. Interface attendue par `Paginator` : `element` et `redraw`. */
export class Overlay {
  readonly element = document.createElementNS(SVG, 'svg');
  private marks: Mark[] = [];
  private areas: Array<{ id: string; rects: DOMRect[] }> = [];

  constructor(private theme: ResolvedTheme) {
    this.element.setAttribute('aria-hidden', 'true');
    Object.assign(this.element.style, { position: 'absolute', top: '0', left: '0', width: '100%', height: '100%', pointerEvents: 'none' });
  }

  set(marks: Mark[], theme: ResolvedTheme): void {
    this.marks = marks;
    this.theme = theme;
    this.redraw();
  }

  redraw(): void {
    this.element.style.mixBlendMode = this.theme === 'light' ? 'multiply' : 'screen';
    this.areas = this.marks.map(({ id, range }) => ({ id, rects: linesOf(range) }));
    this.element.replaceChildren(
      ...this.marks.map((mark, i) => {
        const group = document.createElementNS(SVG, 'g');
        group.setAttribute('fill', highlightHex(mark.color));
        const isLine = mark.drawer === 'underscore' || mark.drawer === 'strikeout';
        group.setAttribute('opacity', isLine ? '0.9' : this.theme === 'light' ? '0.4' : '0.45');
        for (const rect of this.areas[i]!.rects) {
          const box = document.createElementNS(SVG, 'rect');
          const top = mark.drawer === 'underscore' ? rect.bottom - 2 : mark.drawer === 'strikeout' ? rect.top + rect.height / 2 : rect.top;
          for (const [name, value] of Object.entries({ x: rect.left, y: top, width: rect.width, height: isLine ? 2 : rect.height })) {
            box.setAttribute(name, String(value));
          }
          group.append(box);
        }
        return group;
      }),
    );
  }

  /** Surlignage sous ce point, le plus court s'il y en a plusieurs. */
  hit(x: number, y: number): string | null {
    const found = this.areas.filter(({ rects }) => rects.some((rect) => x >= rect.left && x <= rect.right && y >= rect.top - LINE_GAP && y <= rect.bottom + LINE_GAP));
    const size = ({ rects }: { rects: DOMRect[] }) => rects.reduce((sum, { width }) => sum + width, 0);
    return found.sort((a, b) => size(a) - size(b))[0]?.id ?? null;
  }
}
