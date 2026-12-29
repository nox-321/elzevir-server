/** Partie de foliate-js utilisée ici (voir web/vendor/foliate-js/PROVENANCE.md). */

declare module '@foliate/epub.js' {
  export interface Section {
    id: string;
    cfi: string;
    linear: string | null;
    size: number;
    load: () => Promise<string | null>;
    unload: () => void;
    resolveHref: (href: string) => string;
  }

  export interface TocItem {
    /** Posé par `TOCProgress.init`. */
    id?: number;
    label: string;
    href: string | null;
    subitems: TocItem[] | null;
  }

  export interface ManifestItem {
    id: string;
    href: string;
    mediaType: string | null;
  }

  export interface ResolvedTarget {
    index: number;
    anchor: (doc: Document) => Element | Range | number | null;
  }

  export interface ResourceData {
    readonly name: string;
    data: string | Blob | Promise<string | Blob>;
    type: string;
  }

  export interface EpubLoader {
    loadText: (name: string) => Promise<string | null>;
    loadBlob: (name: string, type?: string) => Promise<Blob | null>;
    getSize: (name: string) => number;
    sha1?: (value: string) => Promise<Uint8Array>;
  }

  export class EPUB {
    constructor(loader: EpubLoader);
    init(): Promise<this>;
    destroy(): void;
    resolveCFI(cfi: string): ResolvedTarget;
    resolveHref(href: string): ResolvedTarget | null;
    splitTOCHref(href: string | null): string[];
    getTOCFragment(doc: Document, id: string): Element | null;
    sections: Section[];
    toc?: TocItem[] | null;
    dir: string | null;
    rendition: { layout?: string; spread?: string };
    resources: { manifest: ManifestItem[]; spine: Array<{ idref: string }> };
    /** Reçoit un évènement `data` (`detail: ResourceData`) pour chaque ressource, avant sa mise en `blob:`. */
    transformTarget: EventTarget;
  }
}

declare module '@foliate/epubcfi.js' {
  export function collapse(cfi: string, toEnd?: boolean): string;
  export function fromRange(range: Range): string;
  export function joinIndir(...parts: string[]): string;
}

declare module '@foliate/progress.js' {
  import type { Section, TocItem } from '@foliate/epub.js';

  export class SectionProgress {
    constructor(sections: Section[], sizePerLoc: number, sizePerTimeUnit: number);
    getProgress(index: number, fractionInSection: number, pageFraction?: number): { fraction: number };
    getSection(fraction: number): [index: number, fractionInSection: number];
  }

  export class TOCProgress {
    init(options: {
      toc: TocItem[];
      ids: string[];
      splitHref: (href: string | null) => string[];
      getFragment: (doc: Document, id: string) => Element | null;
    }): Promise<void>;
    getProgress(index: number, range: Range | null): TocItem | null | undefined;
  }
}

declare module '@foliate/paginator.js' {
  export class Paginator extends HTMLElement {
    readonly size: number;
    readonly viewSize: number;
    readonly scrolled: boolean;
    setStyles(styles: string): void;
  }
}

declare module '@foliate/fixed-layout.js' {
  import type { Section } from '@foliate/epub.js';

  export class FixedLayout extends HTMLElement {
    getSpreadOf(section: Section): { index: number; side: string } | undefined;
  }
}

declare module '@foliate/vendor/zip.js' {
  export interface Entry {
    filename: string;
    uncompressedSize: number;
    getData(writer: BlobWriter): Promise<Blob>;
    getData(writer: { writable: WritableStream<Uint8Array<ArrayBuffer>> }): Promise<unknown>;
  }
  export function configure(options: { useWebWorkers: boolean }): void;
  export class BlobReader {
    constructor(blob: Blob);
  }
  export class BlobWriter {
    constructor(type?: string);
  }
  export class ZipReader {
    constructor(reader: BlobReader);
    getEntries(): Promise<Entry[]>;
  }
}
