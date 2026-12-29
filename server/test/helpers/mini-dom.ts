/** Arbre XML minimal, pour les fonctions du lecteur web qui n'ont besoin que de parcourir un document. Pas d'espaces de noms. */
export class MiniNode {
  parent: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  constructor(
    readonly nodeType: number,
    readonly localName: string,
    readonly data: string,
    readonly ownerDocument: { body: MiniNode | null },
  ) {}

  private sibling(step: number, elements: boolean): MiniNode | null {
    const list = this.parent?.childNodes ?? [];
    for (let i = list.indexOf(this) + step; i >= 0 && i < list.length; i += step) if (!elements || list[i]!.nodeType === 1) return list[i]!;
    return null;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): MiniNode | null {
    return this.sibling(1, false);
  }
  get nextElementSibling(): MiniNode | null {
    return this.sibling(1, true);
  }
  get previousElementSibling(): MiniNode | null {
    return this.sibling(-1, true);
  }
  get parentElement(): MiniNode | null {
    return this.parent;
  }
  get children(): MiniNode[] {
    return this.childNodes.filter(({ nodeType }) => nodeType === 1);
  }
  private path(): MiniNode[] {
    return this.parent ? [...this.parent.path(), this] : [this];
  }
  contains(other: MiniNode): boolean {
    return other.path().includes(this);
  }
  closest(name: string): MiniNode | null {
    return this.path().reverse().find(({ localName }) => localName === name) ?? null;
  }
  /** 4 : `other` suit ; 2 : il précède. */
  compareDocumentPosition(other: MiniNode): number {
    const [a, b] = [this.path(), other.path()];
    const split = a.findIndex((node, i) => node !== b[i]);
    if (split < 0) return 4;
    if (!b[split]) return 2;
    const list = a[split]!.parent!.childNodes;
    return list.indexOf(a[split]!) < list.indexOf(b[split]!) ? 4 : 2;
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text: string): string =>
  text.replace(/&(?:#(\d+)|(\w+));/g, (_, code: string | undefined, name: string) => (code ? String.fromCodePoint(Number(code)) : ENTITIES[name]!));

/** `<body>` d'un document XHTML bien formé. */
export function parseBody(xhtml: string): unknown {
  const document: { body: MiniNode | null } = { body: null };
  const root = new MiniNode(1, 'html', '', document);
  let current = root;
  const append = (node: MiniNode): void => {
    node.parent = current;
    current.childNodes.push(node);
  };
  for (const [token, comment, cdata, close, open, , selfClosing] of xhtml.matchAll(
    /<!--([\s\S]*?)-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([\w-]+)>|<([\w-]+)((?:\s[^>]*?)?)(\/?)>|<\?[\s\S]*?\?>|[^<]+/g,
  )) {
    if (comment !== undefined || token.startsWith('<?')) append(new MiniNode(8, '', comment ?? '', document));
    else if (cdata !== undefined) append(new MiniNode(4, '', cdata, document));
    else if (close) current = current.parent!;
    else if (open) {
      const element = new MiniNode(1, open, '', document);
      append(element);
      if (open === 'body') document.body = element;
      if (!selfClosing) current = element;
    } else append(new MiniNode(3, '', decode(token), document));
  }
  return document.body;
}
