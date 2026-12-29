import type { EPUB, ResolvedTarget, TocItem } from '@foliate/epub.js';
import * as CFI from '@foliate/epubcfi.js';
import { FixedLayout } from '@foliate/fixed-layout.js';
import { Paginator } from '@foliate/paginator.js';
import { SectionProgress, TOCProgress } from '@foliate/progress.js';
import type { NewHighlight, PlacedHighlight, ReadingPosition } from '../api';
import type { ResolvedTheme } from '../theme';
import { BookText, type DevicePosition } from './bookText';
import { readNeutralizedHref } from './links';
import { Overlay, type Mark } from './overlay';
import { clampFraction, isReaderMove, tapZone, type ReadingStart } from './position';
import type { ReaderFlow } from './settings';
import { normalizeText } from './textAnchor';
import { parseXPointer } from './xpointer';

/** Ce que `Paginator` et `FixedLayout` ont en commun. */
interface Renderer extends HTMLElement {
  open(book: EPUB): void;
  goTo(target: ResolvedTarget): Promise<void>;
  prev(): Promise<void>;
  next(): Promise<void>;
  destroy(): void;
}

interface RelocateDetail {
  reason?: string | null;
  range: Range | null;
  index: number;
  fraction?: number;
  size?: number;
}

interface OverlayDetail {
  doc: Document;
  index: number;
  attach: (overlay: Overlay) => void;
}

export interface ReaderLocation extends ReadingPosition {
  tocItem: TocItem | null;
}

export interface EngineHandlers {
  /** `moved` : le lecteur a changé de page, par opposition à une nouvelle mise en page du même passage. */
  onLocation: (location: ReaderLocation, moved: boolean) => void;
  onCenterTap: () => void;
  onExternalLink: (url: string) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  /** Un passage est choisi, ou ne l'est plus. */
  onSelection: (selected: boolean) => void;
  /** Appui sur un surlignage. */
  onHighlight: (id: string) => void;
}

const XLINK = 'http://www.w3.org/1999/xlink';
const SELECTION_DELAY_MS = 250;

const fragmentIndex = (pos0: string | null): number | null => {
  const parsed = pos0 === null ? null : parseXPointer(pos0);
  return parsed && parsed.fragment - 1;
};

/** Pilote foliate-js : pages, positions, liens et appuis. Ne connaît ni React ni l'API. */
export class ReaderEngine {
  readonly isFixedLayout: boolean;
  private readonly renderer: Renderer;
  private readonly sectionProgress: SectionProgress;
  private readonly tocProgress = new TOCProgress();
  private started = false;
  private styles = '';
  private lastCfi = '';
  private lastRange: Range | null = null;
  private readonly text: BookText;
  private highlights: readonly PlacedHighlight[] = [];
  private theme: ResolvedTheme = 'light';
  private overlay: { overlay: Overlay; doc: Document; index: number } | null = null;
  private selection: { range: Range; index: number } | null = null;

  private constructor(
    private readonly book: EPUB,
    readText: (name: string) => Promise<string | null>,
    private readonly handlers: EngineHandlers,
  ) {
    this.text = new BookText(book.sections, readText);
    this.isFixedLayout = book.rendition.layout === 'pre-paginated';
    this.sectionProgress = new SectionProgress(book.sections, 1500, 1600);
    this.renderer = (this.isFixedLayout ? new FixedLayout() : new Paginator()) as unknown as Renderer;
  }

  static async create(
    host: HTMLElement,
    book: EPUB,
    readText: (name: string) => Promise<string | null>,
    handlers: EngineHandlers,
  ): Promise<ReaderEngine> {
    const engine = new ReaderEngine(book, readText, handlers);
    await engine.tocProgress.init({
      toc: book.toc ?? [],
      ids: book.sections.map((section) => section.id),
      splitHref: (href) => book.splitTOCHref(href),
      getFragment: (doc, id) => (id ? book.getTOCFragment(doc, id) : null),
    });
    const { renderer } = engine;
    renderer.addEventListener('load', (event) => engine.prepareDocument((event as CustomEvent<{ doc: Document; index: number }>).detail));
    renderer.addEventListener('create-overlayer', (event) => engine.createOverlay((event as CustomEvent<OverlayDetail>).detail));
    renderer.addEventListener('relocate', (event) => engine.relocate((event as CustomEvent<RelocateDetail>).detail));
    renderer.addEventListener('click', (event) => engine.tap(event.clientX));
    if (!engine.isFixedLayout) {
      renderer.setAttribute('margin', '48px');
      renderer.setAttribute('gap', '6%');
      const touch = window.matchMedia('(pointer: coarse)').matches;
      if (touch && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) renderer.setAttribute('animated', '');
    }
    renderer.open(book);
    host.replaceChildren(renderer);
    return engine;
  }

  get toc(): TocItem[] {
    return this.book.toc ?? [];
  }

  get isRtl(): boolean {
    return this.book.dir === 'rtl';
  }

  setStyles(styles: string): void {
    this.styles = styles;
    // Une mise en page fixe garde l'aspect voulu par l'éditeur.
    if (this.renderer instanceof Paginator) this.renderer.setStyles(styles);
  }

  setFlow(flow: ReaderFlow): void {
    if (!this.isFixedLayout) this.renderer.setAttribute('flow', flow);
  }

  /** Affiche la première page. À appeler une seule fois, après les réglages. */
  async start(start: ReadingStart): Promise<void> {
    const target =
      start.kind === 'locator'
        ? this.resolveLocator(start)
        : start.kind === 'device'
          ? await this.resolveDevice(start.position)
          : null;
    await this.renderer.goTo(target ?? { index: this.firstIndex(), anchor: () => 0 });
    this.setStyles(this.styles);
    this.started = true;
  }

  async goToLocator(start: Extract<ReadingStart, { kind: 'locator' }>): Promise<void> {
    const target = this.resolveLocator(start);
    if (target) await this.renderer.goTo(target);
  }

  /** Va à un passage du livre ; `false` si l'adresse ne mène nulle part. */
  async goToHref(href: string): Promise<boolean> {
    const target = this.resolveHref(href);
    if (target) await this.renderer.goTo(target);
    return target !== null;
  }

  setHighlights(highlights: readonly PlacedHighlight[], theme: ResolvedTheme): void {
    this.highlights = highlights;
    this.theme = theme;
    this.drawHighlights();
  }

  private createOverlay({ doc, index, attach }: OverlayDetail): void {
    // Une mise en page fixe est mise à l'échelle dans son cadre : rien ne s'y poserait au bon endroit.
    if (this.isFixedLayout) return;
    const current = { overlay: new Overlay(this.theme), doc, index };
    this.overlay = current;
    attach(current.overlay);
    this.drawHighlights();
    // Les positions des liseuses se lisent dans le document d'origine.
    void this.text.load(index).then(() => this.overlay === current && this.drawHighlights());
  }

  private drawHighlights(): void {
    if (!this.overlay) return;
    const { overlay, doc, index } = this.overlay;
    const marks = this.highlights.flatMap((item): Mark[] => {
      const range = this.rangeOf(item, index, doc);
      return range ? [{ id: item.id, range, color: item.color, drawer: item.drawer }] : [];
    });
    overlay.set(marks, this.theme);
  }

  /** Fichier d'un surlignage d'après son CFI, et passage dans ce document ; `null` s'il n'en a pas ou qu'il n'est plus bon. */
  private resolveCfi(cfi: string | null): ResolvedTarget | null {
    try {
      const target = cfi === null ? null : this.book.resolveCFI(cfi);
      return target && this.book.sections[target.index] ? target : null;
    } catch {
      return null;
    }
  }

  private rangeOf(item: PlacedHighlight, index: number, doc: Document): Range | null {
    const target = this.resolveCfi(item.cfi);
    if (target && target.index !== index) return null;
    try {
      const at = target?.anchor(doc);
      return this.text.highlightIn(index, doc, item, at && typeof at === 'object' && 'startContainer' in at ? at : null);
    } catch {
      return this.text.highlightIn(index, doc, item, null);
    }
  }

  /** Va à un surlignage ; `false` s'il est introuvable dans ce livre. */
  async goToHighlight(item: PlacedHighlight): Promise<boolean> {
    const index = this.resolveCfi(item.cfi)?.index ?? fragmentIndex(item.pos0) ?? (item.text === null ? null : await this.text.sectionOf(item.text));
    if (index === null || !this.book.sections[index]) return false;
    await this.text.load(index);
    await this.renderer.goTo({ index, anchor: (doc) => this.rangeOf(item, index, doc) ?? this.text.pointIn(index, doc, item.pos0) ?? 0 });
    return true;
  }

  /** Passage choisi, prêt à être enregistré ; `null` s'il n'y en a pas, ou sans texte. */
  async selectedPassage(): Promise<Omit<NewHighlight, 'note' | 'color'> | null> {
    if (!this.selection) return null;
    const { range, index } = this.selection;
    const passage = await this.text.passageOf(index, range);
    const section = this.book.sections[index];
    if (!passage || !section) return null;
    const { range: exact, ...place } = passage;
    return {
      ...place,
      cfi: CFI.joinIndir(section.cfi, CFI.fromRange(exact)),
      chapter: this.tocProgress.getProgress(index, exact)?.label.trim().slice(0, 500) || null,
    };
  }

  clearSelection(): void {
    this.selection?.range.startContainer.ownerDocument?.getSelection()?.removeAllRanges();
    this.select(null);
  }

  private select(selection: { range: Range; index: number } | null): void {
    if (!selection && !this.selection) return;
    this.selection = selection;
    this.handlers.onSelection(selection !== null);
  }

  /** Suit la sélection dans une page du livre ; annoncée quand elle ne bouge plus. */
  private followSelection(doc: Document, index: number): void {
    let timer = 0;
    doc.addEventListener('selectionchange', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const selection = doc.getSelection();
        const range = selection?.type === 'Range' ? selection.getRangeAt(0) : null;
        this.select(range && normalizeText(range.toString()) !== '' ? { range: range.cloneRange(), index } : null);
      }, SELECTION_DELAY_MS);
    });
  }

  previous(): void {
    void this.renderer.prev();
  }

  next(): void {
    void this.renderer.next();
  }

  /** Bord gauche ou droit de l'écran : le sens dépend de celui du livre. */
  turn(side: 'left' | 'right'): void {
    if ((side === 'left') === this.isRtl) this.next();
    else this.previous();
  }

  destroy(): void {
    // `Paginator.destroy` échoue si aucune page n'a encore été affichée.
    if (this.started) this.renderer.destroy();
    this.renderer.remove();
    this.book.destroy();
  }

  private firstIndex(): number {
    return Math.max(0, this.book.sections.findIndex((section) => section.linear !== 'no'));
  }

  private resolveLocator({ locator, percentage }: Extract<ReadingStart, { kind: 'locator' }>): ResolvedTarget | null {
    const { sections } = this.book;
    const { href, progression, cfi } = locator;
    try {
      const { index, anchor } = this.book.resolveCFI(cfi);
      if (sections[index]?.id === href) {
        return {
          index,
          anchor: (doc) => {
            try {
              return anchor(doc) ?? progression;
            } catch {
              return progression;
            }
          },
        };
      }
    } catch {
      // Le fichier a changé depuis : on se rabat sur sa partie, puis sur le pourcentage.
    }
    const index = sections.findIndex((section) => section.id === href);
    return index >= 0 ? { index, anchor: () => progression } : this.resolvePercentage(percentage);
  }

  private async resolveDevice(position: DevicePosition): Promise<ResolvedTarget> {
    const place = this.isFixedLayout ? null : await this.text.locate(position);
    if (!place) return this.resolvePercentage(position.percentage);
    return { index: place.section, anchor: (doc) => this.text.rangeAt(doc, place.index) ?? 0 };
  }

  private resolvePercentage(percentage: number): ResolvedTarget {
    const [index, fraction] = this.sectionProgress.getSection(percentage);
    return { index: Math.min(index, this.book.sections.length - 1), anchor: () => clampFraction(fraction) };
  }

  private resolveHref(href: string): ResolvedTarget | null {
    try {
      const target = this.book.resolveHref(href);
      if (!target || !this.book.sections[target.index]) return null;
      return { index: target.index, anchor: (doc) => target.anchor(doc) ?? 0 };
    } catch {
      return null;
    }
  }

  private relocate({ reason, range, index, fraction = 0, size }: RelocateDetail): void {
    const section = this.book.sections[index];
    if (!section) return;
    if (this.selection && this.selection.index !== index) this.select(null);
    // En défilement, foliate-js ne donne pas la part visible.
    const visible = size ?? (this.renderer instanceof Paginator ? this.renderer.size / this.renderer.viewSize : 0);
    const progression = clampFraction(fraction);
    const cfi = CFI.collapse(range ? CFI.joinIndir(section.cfi, CFI.fromRange(range)) : section.cfi);
    // Un simple appui se termine aussi par un évènement `snap`, sur la même page.
    const changed = cfi !== this.lastCfi;
    this.lastCfi = cfi;
    this.lastRange = range;
    const moved = this.started && changed && (isReaderMove(reason) || this.isFixedLayout);
    const location: ReaderLocation = {
      percentage: this.isLastSpread(index) ? 1 : clampFraction(this.sectionProgress.getProgress(index, progression, visible).fraction),
      locator: { href: section.id, progression, cfi, device: range && !this.isFixedLayout ? this.text.anchorOf(index, range) : null },
      tocItem: this.tocProgress.getProgress(index, range) ?? null,
    };
    // En mise en page fixe, un changement de page demandé par son numéro n'a pas de motif.
    this.handlers.onLocation(location, moved);
    if (moved && range && !location.locator.device && !this.isFixedLayout) void this.completeAnchor(location, index, range);
  }

  /** Le document d'origine n'était pas encore lu : la position est redonnée avec son repère, si la page n'a pas changé. */
  private async completeAnchor(location: ReaderLocation, index: number, range: Range): Promise<void> {
    await this.text.load(index);
    if (this.lastRange !== range) return;
    const device = this.text.anchorOf(index, range);
    if (device) this.handlers.onLocation({ ...location, locator: { ...location.locator, device } }, true);
  }

  /** Mise en page fixe, deux pages côte à côte : foliate-js n'annonce que l'une des deux. */
  private isLastSpread(index: number): boolean {
    const { renderer } = this;
    if (!(renderer instanceof FixedLayout) || renderer.clientHeight > renderer.clientWidth) return false;
    const { sections } = this.book;
    const last = sections.at(-1);
    const current = sections[index];
    return !!last && !!current && renderer.getSpreadOf(last)?.index === renderer.getSpreadOf(current)?.index;
  }

  private prepareDocument({ doc, index }: { doc: Document; index: number }): void {
    // Lus d'avance : la position s'enregistre avec son repère, et une page de fin de chapitre se complète avec la suite.
    if (!this.isFixedLayout) for (const near of [index, index + 1]) if (near < this.book.sections.length) void this.text.load(near);
    if (!this.isFixedLayout) this.followSelection(doc, index);
    // L'appui qui annule une sélection ne tourne pas la page.
    let hadSelection = false;
    doc.addEventListener('pointerdown', () => {
      hadSelection = this.selection !== null;
    });
    doc.addEventListener('click', (event) => {
      const link = event.composedPath().find((node): node is Element => (node as Element).localName === 'a' || (node as Element).localName === 'area');
      const href = link?.getAttribute('href') ?? link?.getAttributeNS(XLINK, 'href');
      if (link) event.preventDefault();
      if (link && href) this.follow(href, index);
      else if (event.detail <= 1 && doc.getSelection()?.type !== 'Range' && !hadSelection) {
        const highlight = this.overlay?.doc === doc ? this.overlay.overlay.hit(event.clientX, event.clientY) : null;
        if (highlight !== null) this.handlers.onHighlight(highlight);
        else this.tap(this.toViewportX(event, doc));
      }
    });
    doc.addEventListener('submit', (event) => event.preventDefault());
    doc.addEventListener('keydown', (event) => this.handlers.onKeyDown(event));
  }

  private follow(href: string, index: number): void {
    const link = readNeutralizedHref(href);
    if (link.kind === 'external') this.handlers.onExternalLink(link.url);
    else if (link.kind === 'internal') void this.goToHref(this.book.sections[index]?.resolveHref(link.href) ?? link.href);
  }

  /** Le cadre du livre est plus large que l'écran (toutes les pages côte à côte) et peut être mis à l'échelle. */
  private toViewportX(event: MouseEvent, doc: Document): number {
    const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
    if (!frame) return event.clientX;
    const rect = frame.getBoundingClientRect();
    return rect.left + event.clientX * (rect.width / frame.offsetWidth || 1);
  }

  private tap(x: number): void {
    const rect = this.renderer.getBoundingClientRect();
    const zone = tapZone((x - rect.left) / rect.width);
    // En défilement, tourner la page n'a pas de sens : tout appui montre ou cache les commandes.
    if (zone === 'center' || (this.renderer instanceof Paginator && this.renderer.scrolled)) this.handlers.onCenterTap();
    else this.turn(zone);
  }
}
