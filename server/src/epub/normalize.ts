import { cleanTags } from '../library/tags.js';
import type { Author, NormalizedBook, OpfEdits, OpfMetadata } from './types.js';

/* ------------------------------------------------------------------ */
/* Utilitaires de texte                                                */
/* ------------------------------------------------------------------ */

function compactSpaces(value: string): string {
  return value.replace(/[\s\u00a0\u2000-\u200b\u202f\u205f\u3000]+/g, ' ').trim();
}

/** Unifie apostrophes, guillemets droits, tirets et points de suspension. */
function unifyPunctuation(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201a\u201b\u02bc`\u00b4]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/\u2026/g, '...');
}

const ROMAN_PATTERN = /^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;

export function romanToInt(value: string): number | null {
  if (value.length === 0 || !ROMAN_PATTERN.test(value)) return null;
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < value.length; i += 1) {
    const current = values[value.charAt(i)] ?? 0;
    const next = values[value.charAt(i + 1)] ?? 0;
    total += current < next ? -current : current;
  }
  return total;
}

function hasLowercaseLetter(value: string): boolean {
  return /\p{Ll}/u.test(value);
}

function letterCount(value: string): number {
  return (value.match(/\p{L}/gu) ?? []).length;
}

const ROMAN_CONTEXT_WORDS = new Set(['tome', 'livre', 'volume', 'vol', 'chapitre', 'partie', 'acte', 'part']);
/** Suites de lettres qui sont des chiffres romains valides mais aussi des mots courants. */
const ROMAN_LOOKALIKE_WORDS = new Set(['mi', 'ci', 'di', 'li', 'mix']);

/** MAJUSCULES → casse de phrase, en conservant les chiffres romains (« TOME III », « LOUIS XIV », « HENRI V »). */
function toSentenceCase(value: string): string {
  const tokens = value.toLowerCase().split(' ');
  const lastIndex = tokens.length - 1;
  const mapped = tokens.map((token, index) => {
    const upper = token.toUpperCase();
    if (romanToInt(upper) === null) return token;
    const previous = index > 0 ? (tokens[index - 1] ?? '').replace(/\.$/, '') : '';
    const singleLetterContext = ROMAN_CONTEXT_WORDS.has(previous) || (index === lastIndex && index > 0);
    const isRoman = upper.length >= 2 ? !ROMAN_LOOKALIKE_WORDS.has(token) : singleLetterContext;
    return isRoman ? upper : token;
  });
  return mapped.join(' ').replace(/\p{L}/u, (first) => first.toUpperCase());
}

/* ------------------------------------------------------------------ */
/* Titres                                                              */
/* ------------------------------------------------------------------ */

const TITLE_NOISE: RegExp[] = [
  /\s*[([]\s*[\p{L}]+\s+edition\s*[)\]]/giu,
  /\s*[([]\s*epub\s*[)\]]/giu,
  /\s*-\s*édition\s+fran[cç]aise\s*$/iu,
  /\s*[([]\s*édition\s+fran[cç]aise\s*[)\]]/giu,
  /\s*[([]\s*illustr[ée]e?s?\s*[)\]]/giu,
  /\s*[-([]?\s*\bVF\b\s*[)\]]?\s*$/u,
];

/** Nettoie un titre (NFC, espaces, ponctuation, parasites) sans toucher à la casse. */
function cleanTitleText(raw: string): string {
  let title = compactSpaces(unifyPunctuation(raw.normalize('NFC')));
  for (const pattern of TITLE_NOISE) title = title.replace(pattern, '');
  return compactSpaces(compactSpaces(title).replace(/\s*-\s*$/, ''));
}

/** Convertit en casse de phrase un texte entièrement en majuscules ; les autres textes sont inchangés. */
function applyCase(value: string): string {
  return !hasLowercaseLetter(value) && letterCount(value) >= 3 ? toSentenceCase(value) : value;
}

/**
 * Normalise un titre : NFC, espaces compactés, ponctuation unifiée, parasites retirés,
 * MAJUSCULES converties en casse de phrase.
 */
export function normalizeTitle(raw: string): string {
  return applyCase(cleanTitleText(raw));
}

export interface SeriesParse {
  series: string | null;
  seriesIndex: number | null;
  cleanTitle: string;
}

const SERIES_NUMBER = String.raw`(?<num>\d{1,3}(?:[.,]\d)?|[IVXLCDM]{1,7})`;
const SERIES_MARKER = String.raw`(?:tome|livre|vol(?:ume)?\.?|t\.?\s?|#\s?)`;
const SERIES_PREFIX = new RegExp(
  String.raw`^(?<series>.+?)\s*(?:[-:,]\s*|\s)${SERIES_MARKER}\s*${SERIES_NUMBER}(?![\p{L}\d])\s*(?:[-:.,]\s*|\s+)?(?<rest>.*)$`,
  'iu',
);

function parseSeriesNumber(raw: string): number | null {
  if (/^\d/.test(raw)) {
    const value = Number(raw.replace(',', '.'));
    return Number.isFinite(value) ? value : null;
  }
  return romanToInt(raw);
}

/**
 * Détecte `Série - Tome 3 Titre`, `Série T.3`, `Série T3`, `Série Livre 3`, `Série #3`, `Série - Tome III`,
 * `Série Vol. 3`… Sans nom de série identifiable, ne retourne rien.
 */
export function parseSeries(title: string): SeriesParse {
  const unchanged: SeriesParse = { series: null, seriesIndex: null, cleanTitle: title };
  const match = SERIES_PREFIX.exec(title);
  const groups = match?.groups;
  if (!groups) return unchanged;
  const series = compactSpaces((groups['series'] ?? '').replace(/[-:,\s]+$/, ''));
  const rawNumber = groups['num'] ?? '';
  if (/^[a-z]+$/i.test(rawNumber) && rawNumber !== rawNumber.toUpperCase()) return unchanged;
  const index = parseSeriesNumber(rawNumber);
  if (series.length === 0 || index === null || index <= 0) return unchanged;
  const rest = compactSpaces(groups['rest'] ?? '');
  return { series, seriesIndex: index, cleanTitle: rest.length > 0 ? rest : series };
}

/* ------------------------------------------------------------------ */
/* Auteurs                                                             */
/* ------------------------------------------------------------------ */

function capitalizeWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/(^|[-'])(\p{L})/gu, (_, separator: string, letter: string) => `${separator}${letter.toUpperCase()}`);
}

function fixCapitalization(value: string): string {
  if (hasLowercaseLetter(value) || letterCount(value) < 2) return value;
  return value.split(' ').map(capitalizeWord).join(' ');
}

const SURNAME_PARTICLES = new Set(['le', 'la', 'les']);

/**
 * Sépare un nom d'auteur en `{name: "Prénom Nom", file_as: "Nom, Prénom"}`.
 * Accepte « Prénom Nom » comme « Nom, Prénom ». `existingFileAs` (valeur de l'OPF) est conservé s'il est exploitable.
 */
export function splitAuthorName(raw: string, existingFileAs?: string | null): Author {
  const cleaned = fixCapitalization(compactSpaces(unifyPunctuation(raw.normalize('NFC'))));
  const comma = cleaned.indexOf(',');
  if (comma > 0 && comma === cleaned.lastIndexOf(',')) {
    const surname = compactSpaces(cleaned.slice(0, comma));
    const given = compactSpaces(cleaned.slice(comma + 1));
    if (given.length > 0) return { name: `${given} ${surname}`, file_as: `${surname}, ${given}` };
  }
  const reuse = existingFileAs ? compactSpaces(existingFileAs.normalize('NFC')) : '';
  if (reuse.includes(',')) return { name: cleaned, file_as: fixCapitalization(reuse) };

  const tokens = cleaned.split(' ').filter((token) => token.length > 0);
  if (tokens.length < 2) return { name: cleaned, file_as: cleaned };
  let surnameStart = tokens.length - 1;
  while (surnameStart > 1 && SURNAME_PARTICLES.has((tokens[surnameStart - 1] ?? '').toLowerCase())) surnameStart -= 1;
  const surname = tokens.slice(surnameStart).join(' ');
  const given = tokens.slice(0, surnameStart).join(' ');
  return { name: cleaned, file_as: `${surname}, ${given}` };
}

/** Découpe une chaîne contenant plusieurs auteurs séparés par `;` ou ` & `. */
export function splitAuthorList(raw: string): string[] {
  return raw
    .split(/\s*;\s*|\s+&\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/* ------------------------------------------------------------------ */
/* Titre de tri                                                        */
/* ------------------------------------------------------------------ */

const ARTICLES_COMMON = /^(?<article>l['’]|le\s|la\s|les\s|un\s|une\s|des\s)(?<rest>.+)$/iu;
const ARTICLES_ENGLISH = /^(?<article>the\s|a\s)(?<rest>.+)$/iu;

/**
 * Titre de tri : retire l'article initial (`Le, La, Les, L', Un, Une, Des, The, A`) et le place en suffixe.
 * « The » et « A » ne sont retirés que hors langue française (« A la recherche… » reste intact).
 */
export function computeSortTitle(title: string, language?: string | null): string {
  const normalized = compactSpaces(title.normalize('NFC'));
  const isFrench = (language ?? '').toLowerCase().startsWith('fr');
  const patterns = isFrench ? [ARTICLES_COMMON] : [ARTICLES_COMMON, ARTICLES_ENGLISH];
  for (const pattern of patterns) {
    const groups = pattern.exec(normalized)?.groups;
    const article = groups?.['article'];
    const rest = groups?.['rest']?.trim();
    if (article && rest) {
      const capitalized = rest.replace(/\p{L}/u, (first) => first.toUpperCase());
      return `${capitalized}, ${article.trim().replace(/’/g, "'")}`;
    }
  }
  return normalized;
}

/* ------------------------------------------------------------------ */
/* ISBN, langue, HTML                                                  */
/* ------------------------------------------------------------------ */

/** Retire les préfixes (`urn:isbn:`, `isbn:`) et les séparateurs, sans valider. */
export function stripIsbnDecorations(raw: string): string {
  return raw
    .trim()
    .replace(/^urn:isbn:/i, '')
    .replace(/^isbn(?:-1[03])?\s*:?\s*/i, '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
}

function isValidIsbn10(digits: string): boolean {
  if (!/^\d{9}[\dX]$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i += 1) {
    const char = digits.charAt(i);
    sum += (10 - i) * (char === 'X' ? 10 : Number(char));
  }
  return sum % 11 === 0;
}

function isValidIsbn13(digits: string): boolean {
  if (!/^\d{13}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i += 1) sum += Number(digits.charAt(i)) * (i % 2 === 0 ? 1 : 3);
  return sum % 10 === 0;
}

/** ISBN-10 ou ISBN-13 valide (somme de contrôle) sans préfixe ni tirets, sinon `null`. */
export function normalizeIsbn(raw: string): string | null {
  const digits = stripIsbnDecorations(raw);
  return isValidIsbn10(digits) || isValidIsbn13(digits) ? digits : null;
}

const LANGUAGE_ALIASES: Record<string, string> = {
  fra: 'fr',
  fre: 'fr',
  eng: 'en',
  deu: 'de',
  ger: 'de',
  spa: 'es',
  ita: 'it',
  por: 'pt',
  nld: 'nl',
  dut: 'nl',
  lat: 'la',
  rus: 'ru',
  jpn: 'ja',
  zho: 'zh',
  chi: 'zh',
  ara: 'ar',
  cat: 'ca',
};

/** `fra`, `FR`, `fr_FR` → `fr`, `fr`, `fr-FR`. Retourne `null` si la valeur n'est pas un code de langue. */
export function normalizeLanguage(raw: string): string | null {
  const parts = raw.trim().replace(/_/g, '-').split('-');
  const primaryRaw = (parts[0] ?? '').toLowerCase();
  if (!/^[a-z]{2,3}$/.test(primaryRaw)) return null;
  const primary = LANGUAGE_ALIASES[primaryRaw] ?? primaryRaw;
  const region = parts[1];
  if (region && /^[A-Za-z]{2}$/.test(region)) return `${primary}-${region.toUpperCase()}`;
  return primary;
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith('#')) {
      const code = /^#x/i.test(entity) ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return XML_ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

/** Convertit une description au format HTML (fréquente dans les OPF) en texte brut. */
export function htmlToText(raw: string): string {
  if (!/<[a-z!/][^>]*>/i.test(raw)) return compactSpacesKeepNewlines(raw);
  const withBreaks = raw
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  return compactSpacesKeepNewlines(decodeEntities(withBreaks));
}

function compactSpacesKeepNewlines(value: string): string {
  return value
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ------------------------------------------------------------------ */
/* Plan de normalisation complet (métadonnées OPF → base + réécriture) */
/* ------------------------------------------------------------------ */

function foldForCompare(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface NormalizationPlan {
  book: NormalizedBook;
  edits: OpfEdits;
}

/**
 * Calcule les valeurs normalisées et les modifications minimales à écrire dans l'OPF.
 * Une série déjà présente dans l'OPF n'est jamais écrasée.
 */
export function planNormalization(meta: OpfMetadata, fallbackTitle: string): NormalizationPlan {
  const rawTitle = meta.title && meta.title.trim().length > 0 ? meta.title : fallbackTitle;
  const cleanedTitle = cleanTitleText(rawTitle) || cleanTitleText(fallbackTitle) || 'Sans titre';
  const parsed = parseSeries(cleanedTitle);

  let title = applyCase(cleanedTitle);
  let series = meta.series?.name ?? null;
  let seriesIndex = meta.series?.index ?? null;
  let seriesAdded = false;

  if (meta.series === null) {
    if (parsed.series !== null) {
      title = applyCase(parsed.cleanTitle);
      series = applyCase(parsed.series);
      seriesIndex = parsed.seriesIndex;
      seriesAdded = true;
    }
  } else if (parsed.series !== null && foldForCompare(parsed.series) === foldForCompare(meta.series.name)) {
    title = applyCase(parsed.cleanTitle);
    if (seriesIndex === null) seriesIndex = parsed.seriesIndex;
  }

  const authors: Author[] = [];
  for (const creator of meta.creators) {
    const names = splitAuthorList(creator.name);
    const single = names.length === 1;
    for (const name of names) authors.push(splitAuthorName(name, single ? creator.fileAs : null));
  }

  const language = meta.language ? normalizeLanguage(meta.language) : null;
  const description = meta.description ? htmlToText(meta.description) : null;

  const book: NormalizedBook = {
    title,
    sortTitle: computeSortTitle(title, language),
    authors,
    series,
    seriesIndex,
    language,
    isbn: meta.isbn,
    publisher: meta.publisher,
    publishedDate: meta.date,
    description: description && description.length > 0 ? description : null,
    tags: cleanTags(meta.subjects ?? []),
  };

  const edits: OpfEdits = { title };
  if (authors.length > 0) edits.authors = authors;
  if (language !== null) edits.language = language;
  if (meta.isbn !== null) edits.isbn = meta.isbn;
  if (seriesAdded && series !== null) edits.series = { name: series, index: seriesIndex };
  return { book, edits };
}
