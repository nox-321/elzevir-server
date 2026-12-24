import type { EPUB, ResolvedTarget, TocItem } from '@foliate/epub.js';
import * as CFI from '@foliate/epubcfi.js';
import { FixedLayout } from '@foliate/fixed-layout.js';
import { Paginator } from '@foliate/paginator.js';
import { SectionProgress, TOCProgress } from '@foliate/progress.js';
import type { ReadingPosition } from '../api';
import { readNeutralizedHref } from './links';
import { clampFraction, isReaderMove, tapZone, type ReadingStart } from './position';
import type { ReaderFlow } from './settings';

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

export interface ReaderLocation extends ReadingPosition {
  tocItem: TocItem | null;
}

export interface EngineHandlers {
  /** `moved` : le lecteur a changé de page, par opposition à une nouvelle mise en page du même passage. */
  onLocation: (location: ReaderLocation, moved: boolean) => void;
  onCenterTap: () => void;
  onExternalLink: (url: string) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

const XLINK = 'http://www.w3.org/1999/xlink';

/** Pilote foliate-js : pages, positions, liens et appuis. Ne connaît ni React ni l'API. */
export class ReaderEngine {
  readonly isFixedLayout: boolean;
  private readonly renderer: Renderer;
  private readonly sectionProgress: SectionProgress;
  private readonly tocProgress = new TOCProgress();
  private started = false;
  private styles = '';
  private lastCfi = '';

  private constructor(
    private readonly book: EPUB,
    private readonly handlers: EngineHandlers,
  ) {
    this.isFixedLayout = book.rendition.layout === 'pre-paginated';
    this.sectionProgress = new SectionProgress(book.sections, 1500, 1600);
    this.renderer = (this.isFixedLayout ? new FixedLayout() : new Paginator()) as unknown as Renderer;
  }

  static async create(host: HTMLElement, book: EPUB, handlers: EngineHandlers): Promise<ReaderEngine> {
    const engine = new ReaderEngine(book, handlers);
    await engine.tocProgress.init({
      toc: book.toc ?? [],
      ids: book.sections.map((section) => section.id),
      splitHref: (href) => book.splitTOCHref(href),
      getFragment: (doc, id) => (id ? book.getTOCFragment(doc, id) : null),
    });
    const { renderer } = engine;
    renderer.addEventListener('load', (event) => engine.prepareDocument((event as CustomEvent<{ doc: Document; index: number }>).detail));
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
        : start.kind === 'percentage'
          ? this.resolvePercentage(start.percentage)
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
    // En défilement, foliate-js ne donne pas la part visible.
    const visible = size ?? (this.renderer instanceof Paginator ? this.renderer.size / this.renderer.viewSize : 0);
    const progression = clampFraction(fraction);
    const cfi = CFI.collapse(range ? CFI.joinIndir(section.cfi, CFI.fromRange(range)) : section.cfi);
    // Un simple appui se termine aussi par un évènement `snap`, sur la même page.
    const changed = cfi !== this.lastCfi;
    this.lastCfi = cfi;
    this.handlers.onLocation(
      {
        percentage: this.isLastSpread(index) ? 1 : clampFraction(this.sectionProgress.getProgress(index, progression, visible).fraction),
        locator: { href: section.id, progression, cfi },
        tocItem: this.tocProgress.getProgress(index, range) ?? null,
      },
      // En mise en page fixe, un changement de page demandé par son numéro n'a pas de motif.
      this.started && changed && (isReaderMove(reason) || this.isFixedLayout),
    );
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
    doc.addEventListener('click', (event) => {
      const link = event.composedPath().find((node): node is Element => (node as Element).localName === 'a' || (node as Element).localName === 'area');
      const href = link?.getAttribute('href') ?? link?.getAttributeNS(XLINK, 'href');
      if (link) event.preventDefault();
      if (link && href) this.follow(href, index);
      else if (event.detail <= 1 && doc.getSelection()?.type !== 'Range') this.tap(this.toViewportX(event, doc));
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
