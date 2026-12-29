import path from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { decodeEntities, normalizeIsbn, planNormalization } from '../epub/normalize.js';
import { cleanTags } from '../library/tags.js';
import type { NormalizedBook, OpfCreator, OpfMetadata } from '../epub/types.js';
import type { ReadingDirection } from '../formats.js';

export interface ComicMetadata {
  book: NormalizedBook;
  readingDirection: ReadingDirection | null;
}

/** Mêmes limites que la saisie dans l'interface. */
const MAX = { title: 500, name: 200, authors: 30, description: 20_000 };
/** Au-delà, `Volume` est l'année de la série et non un tome. */
export const MAX_VOLUME = 1000;

const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, processEntities: false, removeNSPrefix: true });

export type Fields = (name: string, maxLength?: number) => string | null;

const NO_FIELDS: Fields = () => null;

/** Texte d'un `ComicInfo.xml` : UTF-8 ou UTF-16 ; à défaut, l'encodage qu'il annonce. */
function decodeXml(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    const declared = /^<\?xml[^>]*?encoding=["']([\w.:-]+)/.exec(data.subarray(0, 200).toString('latin1'))?.[1] ?? '';
    const label = /^(iso-8859|windows-125)/i.test(declared) ? declared : 'windows-1252';
    try {
      return new TextDecoder(label).decode(data);
    } catch {
      return new TextDecoder('windows-1252').decode(data);
    }
  }
}

/** `ComicInfo.xml` décodé et ses champs ; `null` s'il est absent ou illisible. */
export function parseComicInfo(data: Buffer | null): { xml: string; fields: Fields } | null {
  if (!data) return null;
  const xml = decodeXml(data);
  // Aucun ComicInfo n'a de DOCTYPE ; il n'y servirait qu'à déclarer des entités.
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) return null;
  let root: unknown;
  try {
    root = (parser.parse(xml) as Record<string, unknown>)['ComicInfo'];
  } catch {
    return null;
  }
  if (typeof root !== 'object' || root === null || Array.isArray(root)) return null;
  const values = root as Record<string, unknown>;
  const fields: Fields = (name, maxLength = MAX.name) => {
    const value = Object.hasOwn(values, name) ? values[name] : null;
    const text: unknown = Array.isArray(value) ? value[0] : value;
    if (typeof text !== 'string') return null;
    return decodeEntities(text.slice(0, maxLength * 2)).trim().slice(0, maxLength) || null;
  };
  return { xml, fields };
}

function readNumber(raw: string | null): number | null {
  const value = raw === null || !/^\d+([.,]\d+)?$/.test(raw) ? NaN : Number(raw.replace(',', '.'));
  return value < 100_000 ? value : null;
}

function readDate(fields: Fields): string | null {
  const year = readNumber(fields('Year'));
  if (year === null || !Number.isInteger(year) || year < 1000 || year > 9999) return null;
  const parts = [String(year)];
  for (const [name, max] of [['Month', 12], ['Day', 31]] as const) {
    const value = readNumber(fields(name));
    if (value === null || !Number.isInteger(value) || value < 1 || value > max) break;
    parts.push(String(value).padStart(2, '0'));
  }
  return parts.join('-');
}

/** Noms cités par un champ, séparés par des virgules. */
export function readNames(fields: Fields, role: 'Writer' | 'Penciller'): string[] {
  const names = (fields(role, 2_000) ?? '').split(/[,;]/).map((name) => name.trim().slice(0, MAX.name));
  return [...new Set(names.filter((name) => name !== ''))];
}

/** Un ComicInfo sépare genres et étiquettes ; la fiche les réunit. */
export const TAG_FIELDS = ['Genre', 'Tags'] as const;

export const readTagField = (fields: Fields, name: (typeof TAG_FIELDS)[number]): string[] => cleanTags((fields(name, 10_000) ?? '').split(/[,;]/));

export const readTags = (fields: Fields): string[] => cleanTags(TAG_FIELDS.flatMap((name) => readTagField(fields, name)));

function readCreators(fields: Fields): OpfCreator[] {
  const unique = [...new Set([...readNames(fields, 'Writer'), ...readNames(fields, 'Penciller')])];
  return unique.slice(0, MAX.authors).map((name) => ({ name, fileAs: null, role: null }));
}

/**
 * Titre tiré du nom de fichier, tome écrit en toutes lettres pour que la normalisation des titres le reconnaisse :
 * `Blacksad v03 (2005) [Scan].cbz`, `Blacksad 03.cbz` et `Blacksad - 03 - Âme rouge.cbz` donnent la série et le tome.
 */
export function titleFromFileName(originalName: string): string {
  const base = path.basename(originalName, path.extname(originalName)).slice(0, MAX.title);
  const spaced = base.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  const bare = spaced.replace(/(?:\s*(?:\([^()]*\)|\[[^[\]]*\]))+$/, '').trim() || spaced;
  const marked = bare.replace(/\sv(?=\d{1,3}(?!\d))/i, ' Tome ');
  if (marked !== bare) return marked;
  const numbered = /^(.+?)\s(?:-\s)?(\d{1,3})(?:\s-\s(.+))?$/.exec(bare);
  const [, series = '', index = '', title = ''] = numbered ?? [];
  // « Série - Tome 3 » porte déjà son repère : rien à ajouter.
  if (!numbered || !/\p{L}/u.test(series) || /(?:^|\s)(?:tome|livre|vol(?:ume)?\.?|t\.?|#)$/i.test(series)) return bare;
  return `${series.replace(/\s*-$/, '')} - Tome ${index}${title ? ` - ${title}` : ''}`;
}

const EMPTY: OpfMetadata = {
  title: null,
  creators: [],
  language: null,
  isbn: null,
  publisher: null,
  date: null,
  description: null,
  series: null,
  coverHref: null,
};

/** Tome : `Number`, ou `Volume` s'il n'est pas l'année de la série. */
function readIndex(fields: Fields): number | null {
  const volume = readNumber(fields('Volume'));
  return readNumber(fields('Number')) ?? (volume !== null && volume < MAX_VOLUME ? volume : null);
}

/** Ce que dit `ComicInfo.xml`, sans rien déduire du nom du fichier. */
export function readMetadata(fields: Fields): OpfMetadata {
  const series = fields('Series');
  return {
    ...EMPTY,
    title: fields('Title', MAX.title),
    creators: readCreators(fields),
    language: fields('LanguageISO'),
    isbn: normalizeIsbn(fields('GTIN') ?? ''),
    publisher: fields('Publisher'),
    date: readDate(fields),
    description: fields('Summary', MAX.description),
    subjects: readTags(fields),
    series: series === null ? null : { name: series, index: readIndex(fields) },
  };
}

/** Fiche d'une bande dessinée : `ComicInfo.xml` d'abord, nom du fichier à défaut. */
export function readComicMetadata(comicInfo: Buffer | null, originalName: string): ComicMetadata {
  const fields = parseComicInfo(comicInfo)?.fields ?? NO_FIELDS;
  const read = readMetadata(fields);
  const series = read.series?.name ?? null;
  const fromName = planNormalization({ ...EMPTY, title: titleFromFileName(originalName) }, originalName).book;
  // Sans titre, le nom du fichier n'en donne un que s'il parle de la même série.
  const sameSeries = series === null || series.toLowerCase() === fromName.series?.toLowerCase();
  const metadata: OpfMetadata = {
    ...read,
    title: read.title ?? (sameSeries ? null : series),
    series: read.series && { name: read.series.name, index: read.series.index ?? (sameSeries ? fromName.seriesIndex : null) },
  };
  const manga = fields('Manga');
  return {
    book: planNormalization(metadata, titleFromFileName(originalName)).book,
    // « Yes » dit que c'est un manga, pas dans quel sens il se lit : beaucoup sont retournés à la traduction.
    readingDirection: manga === 'YesAndRightToLeft' ? 'rtl' : manga === 'No' ? 'ltr' : null,
  };
}
