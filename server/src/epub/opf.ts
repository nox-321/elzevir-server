import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import type { PlainKey } from '../i18n/messages.js';
import { LocalizedError, msg, type LocalizedText } from '../i18n/text.js';
import { foldText } from '../lib/fold.js';
import { cleanTag } from '../library/tags.js';
import { readUrn, toUrn } from './identity.js';
import { decodeEntities, normalizeIsbn, stripIsbnDecorations } from './normalize.js';
import type { Author, OpfCreator, OpfEdits, OpfMetadata, OpfSeries } from './types.js';

/** OPF illisible, mal formé ou sans nœud `package` / `metadata`. */
export class OpfError extends LocalizedError {
  constructor(text: PlainKey | LocalizedText) {
    super(text);
    this.name = 'OpfError';
  }
}

/* ------------------------------------------------------------------ */
/* Arbre XML ordonné (fast-xml-parser, preserveOrder)                  */
/* ------------------------------------------------------------------ */

type XmlNode = Record<string, unknown>;
type XmlAttrs = Record<string, string>;

const ATTRS_KEY = ':@';
const ATTR_PREFIX = '@_';

const SHARED_OPTIONS = {
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: ATTR_PREFIX,
  processEntities: false,
  commentPropName: '#comment',
  cdataPropName: '#cdata',
} as const;

const parser = new XMLParser({
  ...SHARED_OPTIONS,
  allowBooleanAttributes: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  ignoreDeclaration: false,
  ignorePiTags: false,
});

const builder = new XMLBuilder({
  ...SHARED_OPTIONS,
  format: false,
  suppressEmptyNode: true,
  suppressBooleanAttributes: true,
});

function elementName(node: XmlNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ATTRS_KEY && !key.startsWith('#') && !key.startsWith('?')) return key;
  }
  return null;
}

function localName(name: string): string {
  return name.slice(name.indexOf(':') + 1);
}

function prefixOf(name: string): string {
  const colon = name.indexOf(':');
  return colon === -1 ? '' : name.slice(0, colon);
}

function childrenOf(node: XmlNode): XmlNode[] {
  const name = elementName(node);
  if (name === null) return [];
  const value = node[name];
  return Array.isArray(value) ? (value as XmlNode[]) : [];
}

function isElement(node: XmlNode, local: string): boolean {
  const name = elementName(node);
  return name !== null && localName(name) === local;
}

function attributesOf(node: XmlNode): XmlAttrs {
  const value = node[ATTRS_KEY];
  return value !== null && typeof value === 'object' ? (value as XmlAttrs) : {};
}

function getAttr(node: XmlNode, ...names: string[]): string | null {
  const attrs = attributesOf(node);
  for (const name of names) {
    const value = attrs[`${ATTR_PREFIX}${name}`];
    if (typeof value === 'string') return decodeEntities(value);
  }
  return null;
}

function setAttr(node: XmlNode, name: string, value: string): void {
  node[ATTRS_KEY] = { ...attributesOf(node), [`${ATTR_PREFIX}${name}`]: encodeXmlAttr(value) };
}

function hasAttrKey(node: XmlNode, name: string): boolean {
  return `${ATTR_PREFIX}${name}` in attributesOf(node);
}

function encodeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function encodeXmlAttr(value: string): string {
  return encodeXmlText(value).replace(/"/g, '&quot;');
}

function textOf(nodes: XmlNode[]): string {
  let text = '';
  for (const node of nodes) {
    if ('#text' in node) {
      text += decodeEntities(String(node['#text']));
    } else if ('#cdata' in node) {
      text += (node['#cdata'] as XmlNode[]).map((inner) => String(inner['#text'] ?? '')).join('');
    } else if (elementName(node) !== null) {
      text += textOf(childrenOf(node));
    }
  }
  return text;
}

function elementText(node: XmlNode): string {
  return textOf(childrenOf(node)).trim();
}

function setElementText(node: XmlNode, value: string): void {
  const name = elementName(node);
  if (name === null) return;
  node[name] = [{ '#text': encodeXmlText(value) }];
}

function makeElement(tag: string, attrs: Record<string, string>, text?: string): XmlNode {
  const node: XmlNode = { [tag]: text === undefined ? [] : [{ '#text': encodeXmlText(text) }] };
  const entries = Object.entries(attrs);
  if (entries.length > 0) {
    node[ATTRS_KEY] = Object.fromEntries(entries.map(([key, value]) => [`${ATTR_PREFIX}${key}`, encodeXmlAttr(value)]));
  }
  return node;
}

function isBlankText(node: XmlNode | undefined): boolean {
  return node !== undefined && '#text' in node && String(node['#text']).trim() === '';
}

function parseDocument(xml: string): XmlNode[] {
  const validity = XMLValidator.validate(xml);
  if (validity !== true) throw new OpfError(msg('epub.opfMalformed', { detail: validity.err.msg, line: validity.err.line }));
  return parser.parse(xml) as XmlNode[];
}

interface OpfTree {
  doc: XmlNode[];
  pkg: XmlNode;
  metadata: XmlNode;
  kids: XmlNode[];
  metadataTag: string;
}

function loadTree(body: string): OpfTree {
  const doc = parseDocument(body);
  const pkg = doc.find((node) => isElement(node, 'package'));
  if (!pkg) throw new OpfError('epub.opfNoPackage');
  const metadata = childrenOf(pkg).find((node) => isElement(node, 'metadata'));
  if (!metadata) throw new OpfError('epub.opfNoMetadata');
  return { doc, pkg, metadata, kids: childrenOf(metadata), metadataTag: elementName(metadata) ?? 'metadata' };
}

function stripBom(xml: string): { bom: string; body: string } {
  return xml.startsWith('\uFEFF') ? { bom: '\uFEFF', body: xml.slice(1) } : { bom: '', body: xml };
}

/* ------------------------------------------------------------------ */
/* Lecture                                                             */
/* ------------------------------------------------------------------ */

function elementsOf(kids: XmlNode[], local: string): XmlNode[] {
  return kids.filter((node) => isElement(node, local));
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type RefineMap = Map<string, Map<string, string>>;

function collectRefines(kids: XmlNode[]): RefineMap {
  const refines: RefineMap = new Map();
  for (const meta of elementsOf(kids, 'meta')) {
    const target = getAttr(meta, 'refines');
    const property = getAttr(meta, 'property');
    if (!target || !property) continue;
    const id = target.replace(/^#/, '');
    const forId = refines.get(id) ?? new Map<string, string>();
    forId.set(property, elementText(meta));
    refines.set(id, forId);
  }
  return refines;
}

function parseIndex(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const value = Number(raw.trim().replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

function extractSeries(kids: XmlNode[], refines: RefineMap): OpfSeries | null {
  const metas = elementsOf(kids, 'meta');
  const calibreName = metas.find((meta) => getAttr(meta, 'name') === 'calibre:series');
  const calibreTitle = calibreName ? emptyToNull(getAttr(calibreName, 'content') ?? '') : null;
  if (calibreTitle !== null) {
    const indexMeta = metas.find((meta) => getAttr(meta, 'name') === 'calibre:series_index');
    return { name: calibreTitle, index: parseIndex(indexMeta ? getAttr(indexMeta, 'content') : null) };
  }
  for (const meta of metas) {
    if (getAttr(meta, 'property') !== 'belongs-to-collection') continue;
    const id = getAttr(meta, 'id');
    const props = id ? refines.get(id) : undefined;
    const type = props?.get('collection-type');
    if (type !== undefined && type !== 'series') continue;
    const name = emptyToNull(elementText(meta));
    if (name !== null) return { name, index: parseIndex(props?.get('group-position')) };
  }
  return null;
}

function extractCoverHref(pkg: XmlNode, kids: XmlNode[]): string | null {
  const manifest = childrenOf(pkg).find((node) => isElement(node, 'manifest'));
  const items = manifest ? elementsOf(childrenOf(manifest), 'item') : [];
  const coverMeta = elementsOf(kids, 'meta').find((meta) => getAttr(meta, 'name') === 'cover');
  const coverId = coverMeta ? getAttr(coverMeta, 'content') : null;
  if (coverId) {
    const item = items.find((candidate) => getAttr(candidate, 'id') === coverId);
    const href = item ? getAttr(item, 'href') : null;
    if (href) return href;
  }
  const withProperty = items.find((item) => (getAttr(item, 'properties') ?? '').split(/\s+/).includes('cover-image'));
  return withProperty ? getAttr(withProperty, 'href') : null;
}

/** Extrait les métadonnées d'un OPF sans le modifier. */
export function parseOpf(xml: string): OpfMetadata {
  const { pkg, kids } = loadTree(stripBom(xml).body);
  const refines = collectRefines(kids);

  const titles = elementsOf(kids, 'title');
  const mainTitle =
    titles.find((node) => refines.get(getAttr(node, 'id') ?? '')?.get('title-type') === 'main') ?? titles[0];

  const creators: OpfCreator[] = elementsOf(kids, 'creator')
    .map((node) => {
      const props = refines.get(getAttr(node, 'id') ?? '');
      return {
        name: elementText(node),
        fileAs: emptyToNull(getAttr(node, 'opf:file-as', 'file-as') ?? props?.get('file-as') ?? ''),
        role: getAttr(node, 'opf:role', 'role') ?? props?.get('role') ?? null,
      };
    })
    .filter((creator) => creator.name.length > 0);

  const identifiers = elementsOf(kids, 'identifier').map(elementText);
  const first = (read: (value: string) => string | null): string | null => identifiers.map(read).find((value) => value !== null) ?? null;

  const dates = elementsOf(kids, 'date');
  const publicationDate = dates.find((node) => getAttr(node, 'opf:event', 'event') !== 'modification') ?? dates[0];
  const text = (node: XmlNode | undefined): string | null => (node ? emptyToNull(elementText(node)) : null);

  return {
    title: text(mainTitle),
    creators,
    language: text(elementsOf(kids, 'language')[0]),
    isbn: first(normalizeIsbn),
    elzevirId: first(readUrn),
    publisher: text(elementsOf(kids, 'publisher')[0]),
    date: text(publicationDate),
    description: text(elementsOf(kids, 'description')[0]),
    subjects: elementsOf(kids, 'subject').map(elementText),
    series: extractSeries(kids, refines),
    coverHref: extractCoverHref(pkg, kids),
  };
}

/* ------------------------------------------------------------------ */
/* Écriture ciblée                                                     */
/* ------------------------------------------------------------------ */

const CALIBRE_NAMESPACE = 'http://calibre.kovidgoyal.net/2009/metadata';
const OPF_NAMESPACE = 'http://www.idpf.org/2007/opf';

function ensureNamespace(tree: OpfTree, prefix: string, uri: string): void {
  const key = `xmlns:${prefix}`;
  if (hasAttrKey(tree.pkg, key) || hasAttrKey(tree.metadata, key)) return;
  tree.pkg[ATTRS_KEY] = { ...attributesOf(tree.pkg), [`${ATTR_PREFIX}${key}`]: uri };
}

function detectDcPrefix(kids: XmlNode[]): string {
  for (const node of kids) {
    const name = elementName(node);
    if (name !== null && ['title', 'creator', 'identifier', 'language'].includes(localName(name)) && name.includes(':')) {
      return prefixOf(name);
    }
  }
  return 'dc';
}

function metaTagName(tree: OpfTree): string {
  const prefix = prefixOf(tree.metadataTag);
  return prefix ? `${prefix}:meta` : 'meta';
}

/** Insère `node` juste après `reference` (ou en tête si `reference` est absent), en reprenant l'indentation voisine. */
function insertAfter(kids: XmlNode[], reference: XmlNode | undefined, node: XmlNode): void {
  const referenceIndex = reference ? kids.indexOf(reference) : -1;
  if (referenceIndex === -1) {
    const lastElement = [...kids].reverse().find((candidate) => elementName(candidate) !== null);
    const lastIndex = lastElement ? kids.indexOf(lastElement) : -1;
    if (lastIndex === -1) {
      kids.push(node);
      return;
    }
    insertAfter(kids, lastElement, node);
    return;
  }
  const before = kids[referenceIndex - 1];
  if (isBlankText(before)) {
    kids.splice(referenceIndex + 1, 0, { '#text': String(before?.['#text'] ?? '') }, node);
  } else {
    kids.splice(referenceIndex + 1, 0, node);
  }
}

function removeNode(kids: XmlNode[], node: XmlNode): void {
  const index = kids.indexOf(node);
  if (index === -1) return;
  const removeCount = index > 0 && isBlankText(kids[index - 1]) ? 2 : 1;
  kids.splice(index - (removeCount - 1), removeCount);
}

function refinesNodes(kids: XmlNode[], id: string | null): XmlNode[] {
  if (!id) return [];
  return elementsOf(kids, 'meta').filter((meta) => getAttr(meta, 'refines') === `#${id}`);
}

function lastDcElement(tree: OpfTree, dc: string): XmlNode | undefined {
  const dcElements = tree.kids.filter((node) => {
    const name = elementName(node);
    return name !== null && prefixOf(name) === dc;
  });
  return dcElements[dcElements.length - 1];
}

function setSimple(tree: OpfTree, dc: string, local: string, value: string | null): void {
  const candidates = elementsOf(tree.kids, local);
  const existing =
    local === 'date'
      ? (candidates.find((node) => getAttr(node, 'opf:event', 'event') !== 'modification') ?? candidates[0])
      : candidates[0];
  if (value === null) {
    if (existing) removeNode(tree.kids, existing);
    return;
  }
  if (existing) {
    setElementText(existing, value);
    return;
  }
  const created = makeElement(`${dc}:${local}`, {}, value);
  const anchor = candidates[candidates.length - 1] ?? lastDcElement(tree, dc);
  insertAfter(tree.kids, anchor, created);
}

function setAuthors(tree: OpfTree, dc: string, authors: Author[]): void {
  const creators = elementsOf(tree.kids, 'creator');
  creators.forEach((creator, index) => {
    const author = authors[index];
    const related = refinesNodes(tree.kids, getAttr(creator, 'id'));
    if (!author) {
      for (const node of related) removeNode(tree.kids, node);
      removeNode(tree.kids, creator);
      return;
    }
    setElementText(creator, author.name);
    const fileAsRefine = related.find((node) => getAttr(node, 'property') === 'file-as');
    if (fileAsRefine) {
      setElementText(fileAsRefine, author.file_as);
    } else {
      ensureNamespace(tree, 'opf', OPF_NAMESPACE);
      setAttr(creator, 'opf:file-as', author.file_as);
    }
  });
  let anchor: XmlNode | undefined = creators[Math.min(creators.length, authors.length) - 1] ?? elementsOf(tree.kids, 'title')[0];
  for (const author of authors.slice(creators.length)) {
    ensureNamespace(tree, 'opf', OPF_NAMESPACE);
    const created = makeElement(`${dc}:creator`, { 'opf:file-as': author.file_as, 'opf:role': 'aut' }, author.name);
    insertAfter(tree.kids, anchor, created);
    anchor = created;
  }
}

/** Un sujet qui dit déjà la bonne chose garde sa place, ses attributs et ses précisions ; un texte trop long pour une étiquette reste aussi. */
function setTags(tree: OpfTree, dc: string, tags: string[]): void {
  const missing = new Map(tags.map((tag) => [foldText(tag), tag]));
  const wanted = new Map(missing);
  const subjects = elementsOf(tree.kids, 'subject');
  let anchor: XmlNode | undefined;
  for (const node of subjects) {
    const current = cleanTag(elementText(node));
    const key = current === null ? '' : foldText(current);
    const tag = wanted.get(key);
    if (current !== null && tag === undefined) {
      for (const related of refinesNodes(tree.kids, getAttr(node, 'id'))) removeNode(tree.kids, related);
      removeNode(tree.kids, node);
      continue;
    }
    if (tag !== undefined && tag !== current) setElementText(node, tag);
    missing.delete(key);
    anchor = node;
  }
  for (const tag of missing.values()) {
    const created = makeElement(`${dc}:subject`, {}, tag);
    insertAfter(tree.kids, anchor ?? lastDcElement(tree, dc), created);
    anchor = created;
  }
}

function setIsbn(tree: OpfTree, dc: string, isbn: string | null): void {
  const uniqueId = getAttr(tree.pkg, 'unique-identifier');
  const identifiers = elementsOf(tree.kids, 'identifier');
  const isbnNodes = identifiers.filter((node) => normalizeIsbn(elementText(node)) !== null);
  if (isbn === null) {
    for (const node of isbnNodes) if (getAttr(node, 'id') !== uniqueId) removeNode(tree.kids, node);
    return;
  }
  const first = isbnNodes[0];
  if (first) {
    const current = elementText(first);
    const bare = current.replace(/^urn:isbn:/i, '').replace(/^isbn:?\s*/i, '');
    if (bare === isbn || getAttr(first, 'id') === uniqueId) return;
    setElementText(first, `${/^urn:isbn:/i.test(current) ? 'urn:isbn:' : ''}${isbn}`);
    return;
  }
  const created = makeElement(`${dc}:identifier`, {}, `urn:isbn:${isbn}`);
  insertAfter(tree.kids, identifiers[identifiers.length - 1] ?? lastDcElement(tree, dc), created);
}

/** Identifiants Elzevir que l'on peut remplacer : pas celui du paquet, dont dépend la lecture des polices protégées. */
function elzevirNodes(tree: OpfTree): XmlNode[] {
  const uniqueId = getAttr(tree.pkg, 'unique-identifier');
  return elementsOf(tree.kids, 'identifier').filter((node) => readUrn(elementText(node)) !== null && (uniqueId === null || getAttr(node, 'id') !== uniqueId));
}

/** Après les autres : des lecteurs prennent le premier identifiant venu pour déchiffrer les polices. */
function setElzevirId(tree: OpfTree, dc: string, uuid: string): void {
  for (const node of elzevirNodes(tree)) removeNode(tree.kids, node);
  const anchor = elementsOf(tree.kids, 'identifier').pop() ?? lastDcElement(tree, dc);
  insertAfter(tree.kids, anchor, makeElement(`${dc}:identifier`, {}, toUrn(uuid)));
}

/** `after` est-il `before` avec cet identifiant Elzevir en plus, une seule fois, et rien d'autre de changé ? */
export function isMarkedCopy(before: string, after: string, uuid: string): boolean {
  const withoutId = (xml: string): { found: string[]; rest: string } => {
    const tree = loadTree(stripBom(xml).body);
    const nodes = elzevirNodes(tree);
    for (const node of nodes) removeNode(tree.kids, node);
    return { found: nodes.map(elementText), rest: JSON.stringify(tree.doc) };
  };
  const [old, marked] = [withoutId(before), withoutId(after)];
  return marked.found.length === 1 && marked.found[0] === toUrn(uuid) && marked.rest === old.rest;
}

function formatIndex(index: number): string {
  return String(index);
}

function isCalibreMeta(node: XmlNode, name: string): boolean {
  return getAttr(node, 'name') === name;
}

function setSeries(tree: OpfTree, series: OpfSeries | null): void {
  const metaTag = metaTagName(tree);
  const metas = elementsOf(tree.kids, 'meta');
  const calibreSeries = metas.filter((meta) => isCalibreMeta(meta, 'calibre:series'));
  const calibreIndex = metas.filter((meta) => isCalibreMeta(meta, 'calibre:series_index'));
  const collections = metas.filter((meta) => {
    if (getAttr(meta, 'property') !== 'belongs-to-collection') return false;
    const type = refinesNodes(tree.kids, getAttr(meta, 'id')).find((node) => getAttr(node, 'property') === 'collection-type');
    return !type || elementText(type) === 'series';
  });

  if (series === null) {
    for (const node of [...calibreSeries, ...calibreIndex]) removeNode(tree.kids, node);
    for (const collection of collections) {
      for (const node of refinesNodes(tree.kids, getAttr(collection, 'id'))) removeNode(tree.kids, node);
      removeNode(tree.kids, collection);
    }
    return;
  }

  const hasAny = calibreSeries.length > 0 || collections.length > 0;
  const indexText = series.index === null ? null : formatIndex(series.index);

  const calibreFirst = calibreSeries[0];
  if (calibreFirst) {
    setAttr(calibreFirst, 'content', series.name);
    const indexNode = calibreIndex[0];
    if (indexNode && indexText === null) removeNode(tree.kids, indexNode);
    else if (indexNode && indexText !== null) setAttr(indexNode, 'content', indexText);
    else if (indexText !== null) {
      insertAfter(tree.kids, calibreFirst, makeElement(metaTag, { name: 'calibre:series_index', content: indexText }));
    }
  }

  const collection = collections[0];
  if (collection) {
    setElementText(collection, series.name);
    let id = getAttr(collection, 'id');
    if (!id) {
      id = 'elzevir-series';
      setAttr(collection, 'id', id);
    }
    const position = refinesNodes(tree.kids, id).find((node) => getAttr(node, 'property') === 'group-position');
    if (position && indexText === null) removeNode(tree.kids, position);
    else if (position && indexText !== null) setElementText(position, indexText);
    else if (indexText !== null) {
      insertAfter(tree.kids, collection, makeElement(metaTag, { refines: `#${id}`, property: 'group-position' }, indexText));
    }
  }

  if (hasAny) return;

  ensureNamespace(tree, 'calibre', CALIBRE_NAMESPACE);
  const anchor = [...elementsOf(tree.kids, 'meta')].pop() ?? tree.kids.find((node) => elementName(node) !== null);
  const created: XmlNode[] = [makeElement(metaTag, { name: 'calibre:series', content: series.name })];
  if (indexText !== null) created.push(makeElement(metaTag, { name: 'calibre:series_index', content: indexText }));
  if ((getAttr(tree.pkg, 'version') ?? '').startsWith('3')) {
    created.push(makeElement(metaTag, { property: 'belongs-to-collection', id: 'elzevir-series' }, series.name));
    created.push(makeElement(metaTag, { refines: '#elzevir-series', property: 'collection-type' }, 'series'));
    if (indexText !== null) {
      created.push(makeElement(metaTag, { refines: '#elzevir-series', property: 'group-position' }, indexText));
    }
  }
  let previous = anchor;
  for (const node of created) {
    insertAfter(tree.kids, previous, node);
    previous = node;
  }
}

/** Le constructeur XML perd les retours à la ligne situés hors de l'élément racine : on rétablit ceux de l'original. */
function restoreOuterWhitespace(original: string, built: string): string {
  const afterDeclaration = /^<\?xml[^?]*\?>(\s+)/.exec(original)?.[1];
  const withPrologue = afterDeclaration ? built.replace(/^(<\?xml[^?]*\?>)(?=<)/, `$1${afterDeclaration}`) : built;
  const trailing = /\s*$/.exec(original)?.[0] ?? '';
  return `${withPrologue.trimEnd()}${trailing}`;
}

/**
 * Réécrit uniquement les nœuds concernés par `edits` ; tout le reste de l'OPF est reproduit tel quel.
 * Le résultat est validé (XML bien formé) avant d'être retourné.
 */
export function rewriteOpf(xml: string, edits: OpfEdits): string {
  const { bom, body } = stripBom(xml);
  const tree = loadTree(body);
  const dc = detectDcPrefix(tree.kids);

  if (edits.title !== undefined) setSimple(tree, dc, 'title', edits.title);
  if (edits.authors !== undefined) setAuthors(tree, dc, edits.authors);
  if (edits.language !== undefined) setSimple(tree, dc, 'language', edits.language);
  if (edits.isbn !== undefined) setIsbn(tree, dc, edits.isbn === null ? null : stripIsbnDecorations(edits.isbn));
  if (edits.publisher !== undefined) setSimple(tree, dc, 'publisher', edits.publisher);
  if (edits.publishedDate !== undefined) setSimple(tree, dc, 'date', edits.publishedDate);
  if (edits.description !== undefined) setSimple(tree, dc, 'description', edits.description);
  if (edits.tags !== undefined) setTags(tree, dc, edits.tags);
  if (edits.series !== undefined) setSeries(tree, edits.series);
  if (edits.elzevirId !== undefined) setElzevirId(tree, dc, edits.elzevirId);

  const output = restoreOuterWhitespace(body, builder.build(tree.doc) as string);
  const validity = XMLValidator.validate(output);
  if (validity !== true) throw new OpfError(msg('epub.opfRewriteMalformed', { detail: validity.err.msg }));
  return `${bom}${output}`;
}

/**
 * Applique `edits` et indique si le résultat diffère réellement d'une simple relecture/réécriture de l'OPF
 * (une édition sans effet ne doit pas changer le hash du fichier).
 */
export function readOpfForEdit(xml: string, edits: OpfEdits): { xml: string; changed: boolean } {
  const rewritten = rewriteOpf(xml, edits);
  return { xml: rewritten, changed: rewritten !== rewriteOpf(xml, {}) };
}
