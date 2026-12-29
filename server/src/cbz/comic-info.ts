import { setInComment } from '../epub/identity.js';
import { planNormalization, splitAuthorName } from '../epub/normalize.js';
import { foldText } from '../lib/fold.js';
import type { BookFields } from '../repos/books.js';
import { MAX_VOLUME, TAG_FIELDS, parseComicInfo, readMetadata, readNames, readTagField, type Fields } from './metadata.js';

/** Champs d'une fiche qui vont dans `ComicInfo.xml` : tous, sauf ceux qui ne servent qu'au tri. */
export type ComicDetails = Omit<BookFields, 'sort_title' | 'authors'> & { authors: string[] };

export function comicDetails(book: BookFields): ComicDetails {
  const { title, series, series_index, language, isbn, publisher, published_date, description, tags } = book;
  return { title, series, series_index, language, isbn, publisher, published_date, description, tags: tags ?? null, authors: book.authors.map(({ name }) => name) };
}

export function sameDetails(a: ComicDetails, b: ComicDetails): boolean {
  // `tags` manque dans une fiche enregistrée avant la 1.6.1.
  return (Object.keys(a) as Array<keyof ComicDetails>).every((key) => JSON.stringify(a[key] ?? null) === JSON.stringify(b[key] ?? null));
}

/** Ordre du schéma de ComicInfo : un élément ajouté y prend sa place. */
const ELEMENT_ORDER = [
  'Title', 'Series', 'Number', 'Count', 'Volume', 'AlternateSeries', 'AlternateNumber', 'AlternateCount', 'Summary', 'Notes',
  'Year', 'Month', 'Day', 'Writer', 'Penciller', 'Inker', 'Colorist', 'Letterer', 'CoverArtist', 'Editor', 'Translator',
  'Publisher', 'Imprint', 'Genre', 'Tags', 'Web', 'PageCount', 'LanguageISO', 'Format', 'BlackAndWhite', 'Manga', 'Characters',
  'Teams', 'Locations', 'ScanInformation', 'StoryArc', 'StoryArcNumber', 'SeriesGroup', 'AgeRating', 'Pages', 'CommunityRating',
  'MainCharacterOrTeam', 'Review', 'GTIN',
];

/** Éléments à écrire ; `null` : à retirer. Ceux qui disent déjà la bonne chose n'y figurent pas. */
type Changes = Map<string, string | null>;

const EMPTY_INFO =
  '<?xml version="1.0" encoding="utf-8"?>\n' +
  '<ComicInfo xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n</ComicInfo>\n';

function joinNames(names: string[]): string | null {
  return names.map((name) => name.replace(/\s*[,;]+\s*/g, ' ').trim()).join(', ') || null;
}

/** Un dessinateur reste dessinateur ; un nom nouveau est écrit comme scénariste, faute d'en savoir plus. */
function authorChanges(fields: Fields, authors: string[], changes: Changes): void {
  const inFile = (role: 'Writer' | 'Penciller'): string[] => readNames(fields, role).map((name) => splitAuthorName(name).name);
  const writers = inFile('Writer');
  const pencillers = inFile('Penciller');
  const wantedPencillers = authors.filter((name) => pencillers.includes(name));
  const wantedWriters = authors.filter((name) => writers.includes(name) || !pencillers.includes(name));
  if (wantedWriters.join() !== writers.join()) changes.set('Writer', joinNames(wantedWriters));
  if (wantedPencillers.join() !== pencillers.join()) changes.set('Penciller', joinNames(wantedPencillers));
}

/** Un genre reste un genre ; une étiquette nouvelle est écrite dans `Tags`. La virgule, qui y sépare les étiquettes, devient une espace. */
function tagChanges(fields: Fields, tags: string[], changes: Changes): void {
  const missing = new Map(tags.map((tag) => [foldText(tag.replace(/\s*[,;]+\s*/g, ' ').trim()), tag]));
  const wanted = new Map(missing);
  const kept = TAG_FIELDS.map((name) => {
    const inFile = readTagField(fields, name);
    const result = inFile.flatMap((tag) => wanted.get(foldText(tag)) ?? []);
    for (const tag of inFile) missing.delete(foldText(tag));
    return { name, inFile, result };
  });
  for (const { name, inFile, result } of kept) {
    const next = joinNames(name === 'Tags' ? [...result, ...missing.values()] : result);
    if (next !== joinNames(inFile)) changes.set(name, next);
  }
}

function planChanges(fields: Fields, wanted: ComicDetails): Changes {
  const raw = readMetadata(fields);
  const { book } = planNormalization(raw, '');
  const changes: Changes = new Map();
  if (raw.title !== wanted.title) changes.set('Title', wanted.title);
  if ((raw.series?.name ?? null) !== wanted.series) changes.set('Series', wanted.series);
  if ((raw.series?.index ?? null) !== wanted.series_index) {
    changes.set('Number', wanted.series_index === null ? null : String(wanted.series_index));
    // Un tome effacé reviendrait par `Volume`, lu à défaut de `Number`. L'année de la série, elle, reste.
    if (wanted.series_index === null && Number(fields('Volume')) < MAX_VOLUME) changes.set('Volume', null);
  }
  if (book.description !== wanted.description) changes.set('Summary', wanted.description);
  if (book.publishedDate !== wanted.published_date) {
    const [year, month, day] = wanted.published_date?.slice(0, 10).split('-') ?? [];
    for (const [name, part] of [['Year', year], ['Month', month], ['Day', day]] as const) {
      changes.set(name, part === undefined ? null : String(Number(part)));
    }
  }
  if (book.authors.map(({ name }) => name).join('\n') !== wanted.authors.join('\n')) authorChanges(fields, wanted.authors, changes);
  if (book.publisher !== wanted.publisher) changes.set('Publisher', wanted.publisher);
  if (book.language !== wanted.language) changes.set('LanguageISO', wanted.language);
  if (book.isbn !== wanted.isbn) changes.set('GTIN', wanted.isbn);
  if (wanted.tags) tagChanges(fields, wanted.tags, changes);
  return changes;
}

interface Element {
  name: string;
  start: number;
  end: number;
}

const MARKUP = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([^\s/>]+)(?:"[^"]*"|'[^']*'|[^"'>])*>/g;

/** Enfants directs de la racine d'un XML déjà validé, et place de la balise qui la ferme. */
function readChildren(xml: string): { children: Element[]; prefix: string; close: number } {
  const children: Element[] = [];
  let prefix = '';
  let depth = 0;
  let start = 0;
  for (const match of xml.matchAll(MARKUP)) {
    const [markup, slash, tag] = match;
    if (tag === undefined) continue;
    const colon = tag.indexOf(':');
    if (depth === 0) prefix = tag.slice(0, colon + 1);
    if (slash) {
      depth -= 1;
      if (depth === 0) return { children, prefix, close: match.index };
    } else {
      if (depth === 1) start = match.index;
      if (!markup.endsWith('/>')) depth += 1;
    }
    if (depth === 1 && (slash || markup.endsWith('/>'))) {
      children.push({ name: tag.slice(colon + 1), start, end: match.index + markup.length });
    }
  }
  throw new Error('ComicInfo.xml sans racine fermée.');
}

function escapeText(value: string): string {
  return value
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Pose un élément sans toucher au reste du texte, pas même à sa mise en page. */
function applyChange(xml: string, name: string, value: string | null): string {
  const { children, prefix, close } = readChildren(xml);
  const element = value === null ? '' : `<${prefix}${name}>${escapeText(value)}</${prefix}${name}>`;
  const existing = children.filter((child) => child.name === name);
  if (existing.length > 0) {
    let result = xml;
    for (const [index, { start, end }] of [...existing.entries()].reverse()) {
      const kept = index === 0 ? element : '';
      const before = kept ? result.slice(0, start) : result.slice(0, start).trimEnd();
      result = before + kept + result.slice(end);
    }
    return result;
  }
  if (!element) return xml;
  const rank = ELEMENT_ORDER.indexOf(name);
  const previous = children.findLast((child) => ELEMENT_ORDER.includes(child.name) && ELEMENT_ORDER.indexOf(child.name) < rank);
  const neighbour = previous ?? children[0];
  const indent = neighbour ? (/\s*$/.exec(xml.slice(0, neighbour.start))?.[0] ?? '') : '\n  ';
  if (previous) return xml.slice(0, previous.end) + indent + element + xml.slice(previous.end);
  if (neighbour) return xml.slice(0, neighbour.start) + element + indent + xml.slice(neighbour.start);
  return xml.slice(0, close).trimEnd() + indent + element + '\n' + xml.slice(close);
}

/**
 * `ComicInfo.xml` corrigé d'après la fiche ; `null` s'il n'y a rien à y changer. Tout ce qu'Elzevir ne connaît pas est gardé.
 * Absent ou illisible, il est remplacé par un fichier neuf.
 */
export function writeComicInfo(current: Buffer | null, wanted: ComicDetails): Buffer | null {
  const parsed = parseComicInfo(current);
  const changes = planChanges(parsed?.fields ?? (() => null), wanted);
  if (changes.size === 0) return null;
  let xml = parsed?.xml ?? EMPTY_INFO;
  for (const [name, value] of changes) xml = applyChange(xml, name, value);
  return toUtf8(xml);
}

/** Relu d'un encodage quelconque, toujours écrit en UTF-8. */
function toUtf8(xml: string): Buffer {
  const declared = xml.replace(/^(<\?xml[^>]*?encoding=)(?:"[^"]*"|'[^']*')/, (whole, start: string) => (/utf-8/i.test(whole) ? whole : `${start}"utf-8"`));
  return Buffer.from(declared, 'utf8');
}

/** Ce `ComicInfo.xml` avec l'identifiant du livre ; un fichier neuf s'il est absent, `null` s'il est illisible : on n'y touche pas. */
export function writeIdentity(current: Buffer | null, uuid: string): Buffer | null {
  const xml = current ? parseComicInfo(current)?.xml : EMPTY_INFO;
  return xml === undefined ? null : toUtf8(setInComment(xml, uuid));
}
