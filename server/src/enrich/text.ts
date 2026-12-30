import { htmlToText, normalizeIsbn, normalizeLanguage, normalizeTitle, parseSeries, splitAuthorName } from '../epub/normalize.js';
import type { Author } from '../epub/types.js';

/** Un peu moins que les limites de `PATCH /api/books/:id` (500 et 200) : la mise en forme peut allonger la valeur. */
export const MAX_TITLE = 450;
export const MAX_NAME = 180;

/** Minuscules, sans accents ni ponctuation : sert à comparer, jamais à afficher. */
export function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Texte d'une source : sans caractères interdits en XML (il finira dans l'OPF), limité à `max` caractères. */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value
    .replace(/[\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned === '' ? null : truncate(cleaned, max);
}

/** Description en texte brut, paragraphes conservés. */
export function cleanDescription(value: unknown, max = 20_000): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = htmlToText(value.replace(/\r\n?/g, '\n'))
    .replace(/[\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, '')
    .trim();
  return cleaned === '' ? null : truncate(cleaned, max);
}

function truncate(value: string, max: number): string {
  // Une coupure au milieu d'une paire de substitution laisserait un caractère invalide.
  return value.length <= max ? value : value.slice(0, max).replace(/[\ud800-\udbff]$/, '').trimEnd();
}

/** ISBN-13 équivalent d'un ISBN valide, sinon `null`. */
export function toIsbn13(raw: string): string | null {
  const isbn = normalizeIsbn(raw);
  if (isbn === null || isbn.length === 13) return isbn;
  const body = `978${isbn.slice(0, 9)}`;
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

/** Langue exploitable ; les codes « indéterminé » et « plusieurs langues » sont écartés. */
export function cleanLanguage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const language = normalizeLanguage(value);
  return language === null || ['und', 'mul', 'zxx', 'mis'].includes(language) ? null : language;
}

export function sameLanguage(a: string, b: string): boolean {
  const primary = (value: string) => (normalizeLanguage(value) ?? value).split('-')[0];
  return primary(a) === primary(b);
}

const MONTHS: ReadonlyArray<readonly string[]> = [
  ['jan', 'january', 'janvier', 'janv'],
  ['feb', 'february', 'fevrier', 'fevr'],
  ['mar', 'march', 'mars'],
  ['apr', 'april', 'avril', 'avr'],
  ['may', 'mai'],
  ['jun', 'june', 'juin'],
  ['jul', 'july', 'juillet', 'juil'],
  ['aug', 'august', 'aout'],
  ['sep', 'sept', 'september', 'septembre'],
  ['oct', 'october', 'octobre'],
  ['nov', 'november', 'novembre'],
  ['dec', 'december', 'decembre'],
];

function isRealDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Date de publication au format `AAAA`, `AAAA-MM` ou `AAAA-MM-JJ`. Open Library la donne en texte libre
 * (« Aug 26, 2021 », « 8 décembre 2015 », « c1999 ») ; une date tout en chiffres et ambiguë se réduit à l'année.
 */
export function normalizeDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const iso = /^\s*(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:[T ].*)?$/.exec(value);
  const pad = (part: number) => String(part).padStart(2, '0');
  const year = Number(iso?.[1] ?? /(?<!\d)(1[4-9]\d{2}|20\d{2})(?!\d)/.exec(value)?.[1] ?? NaN);
  if (!(year >= 1400 && year <= 2099)) return null;
  const words = fold(value).split(' ');
  const month = iso?.[2] ? Number(iso[2]) : MONTHS.findIndex((names) => words.some((word) => names.includes(word))) + 1;
  if (month < 1 || month > 12) return String(year);
  const day = Number(iso ? iso[3] : words.map((word) => /^(\d{1,2})(?:er|st|nd|rd|th)?$/.exec(word)?.[1]).find(Boolean));
  return day >= 1 && isRealDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : `${year}-${pad(month)}`;
}

/* ------------------------------------------------------------------ */
/* Titres                                                              */
/* ------------------------------------------------------------------ */

/** 2 : même titre ; 1 : très proche ; 0 : différent. */
export type TitleRank = 0 | 1 | 2;

/** Compare deux titres. Des numéros différents (« volume 1 », « volume 2 ») désignent des livres différents. */
export function compareTitles(a: string, b: string): TitleRank {
  const left = fold(a).split(' ').filter(Boolean);
  const right = fold(b).split(' ').filter(Boolean);
  if (left.length === 0 || right.length === 0) return 0;
  if (left.join(' ') === right.join(' ')) return 2;
  const numbers = (tokens: string[]) => tokens.filter((token) => /^\d+$/.test(token)).map(Number).join(' ');
  if (numbers(left) !== '' && numbers(right) !== '' && numbers(left) !== numbers(right)) return 0;
  const rest = [...right];
  let common = 0;
  for (const token of left) {
    const index = rest.indexOf(token);
    if (index === -1) continue;
    rest.splice(index, 1);
    common += 1;
  }
  return (2 * common) / (left.length + right.length) >= 0.8 ? 1 : 0;
}

/** Le second titre est le premier, suivi d'un sous-titre. Un numéro annonce plutôt un autre tome. */
function isSubtitled(title: string, longer: string): boolean {
  const [main = '', ...rest] = longer.split(/\s*[:([–—]\s*|\s+-\s+/);
  return rest.length > 0 && !/\d/.test(rest.join(' ')) && compareTitles(title, main) === 2;
}

/** Titres trop différents pour être ceux du même livre, dans deux fichiers au même ISBN. */
export function areTitlesDifferent(a: string, b: string): boolean {
  return compareTitles(a, b) === 0 && !isSubtitled(a, b) && !isSubtitled(b, a);
}

export interface TitleReading {
  title: string;
  series: string | null;
  seriesIndex: number | null;
  /** Proximité avec le titre du livre. */
  rank: TitleRank;
}

type Reading = Omit<TitleReading, 'rank'>;

const VOLUME_ONLY = /^(?:tome|livre|vol(?:ume)?\.?|t\.?|#)\s*(?:\d|[IVXLC]+\b)/iu;

function readSeries(text: string): Reading | null {
  const { series, seriesIndex, cleanTitle } = parseSeries(text);
  if (series === null || series.length > MAX_NAME) return null;
  return { title: normalizeTitle(cleanTitle), series: normalizeTitle(series).replace(/\.$/, ''), seriesIndex };
}

/**
 * Démêle titre, série et tome dans les titres d'une source : « Dune - Tome 3 Les Enfants de Dune »,
 * « Rythme de guerre (Les Archives de Roshar, Tome 4) », « Le Seigneur des anneaux » + « La Communauté de l'anneau.
 * Tome I »… Quand plusieurs lectures sont possibles, celle qui retrouve le titre connu du livre l'emporte.
 */
export function readTitle(rawTitle: string, rawSubtitle: string | null, known: { title: string; series_index: number | null }): TitleReading {
  const title = normalizeTitle(rawTitle);
  const subtitle = rawSubtitle === null ? null : normalizeTitle(rawSubtitle);
  const plain: Reading = { title, series: null, seriesIndex: null };
  const sure: Array<Reading | null> = [];
  /** Lectures plausibles, à ne croire que si elles retrouvent le titre connu. */
  const guesses: Array<Reading | null> = [];

  const brackets = /^(.+?)\s*[([]([^()[\]]+)[)\]]$/.exec(title);
  const inBrackets = brackets ? readSeries(brackets[2] ?? '') : null;
  if (brackets && inBrackets) sure.push({ ...inBrackets, title: normalizeTitle(brackets[1] ?? '') });
  else sure.push(readSeries(title));

  if (subtitle !== null) {
    if (VOLUME_ONLY.test(subtitle)) {
      sure.push(readSeries(`${title} - ${subtitle}`));
    } else {
      const inSubtitle = readSeries(subtitle);
      if (inSubtitle) {
        guesses.push({ ...inSubtitle, title });
        guesses.push({ title: inSubtitle.series ?? title, series: title, seriesIndex: inSubtitle.seriesIndex });
      }
      guesses.push({ ...plain, title: subtitle.replace(/^\d{1,2}\.\s*/, '') }, { ...plain, title: `${title} : ${subtitle}` });
    }
  }
  const lastPart = title.split(/\s*:\s+|\s+-\s+/).pop();
  if (lastPart && lastPart !== title) guesses.push({ ...plain, title: lastPart });

  /** Un tome est annoncé, et ce n'est pas celui du livre. */
  const otherVolume = sure.some(
    (reading) => reading?.seriesIndex != null && known.series_index !== null && reading.seriesIndex !== known.series_index,
  );
  let best: TitleReading | null = null;
  for (const reading of [...sure, ...guesses, plain]) {
    if (reading === null || reading.title === '') continue;
    let rank = compareTitles(known.title, reading.title);
    if (reading.seriesIndex !== null) {
      if (known.series_index !== null && known.series_index !== reading.seriesIndex) rank = 0;
      // « Dune, tome 2 » : le titre seul ne dit pas s'il s'agit du bon volume.
      else if (known.series_index === null && reading.title === reading.series) rank = Math.min(rank, 1) as TitleRank;
    } else if (otherVolume) {
      rank = Math.min(rank, 1) as TitleRank;
    }
    if (rank > (best?.rank ?? 0)) best = { ...reading, rank };
  }
  return best ?? { ...(sure.find((reading) => reading !== null) ?? plain), rank: 0 };
}

/* ------------------------------------------------------------------ */
/* Auteurs                                                             */
/* ------------------------------------------------------------------ */

function nameParts(author: Author): { surname: string; given: string } {
  const [surname = '', given = ''] = author.file_as.split(',');
  return { surname: fold(surname), given: fold(given).split(' ')[0] ?? '' };
}

/** Même personne, initiales comprises : « J.R.R. Tolkien » et « John Ronald Reuel Tolkien ». */
export function sameAuthor(a: Author, b: Author): boolean {
  if (fold(a.name) !== '' && fold(a.name).split(' ').sort().join(' ') === fold(b.name).split(' ').sort().join(' ')) return true;
  const left = nameParts(a);
  const right = nameParts(b);
  if (left.surname === '' || left.surname !== right.surname || left.given === '' || right.given === '') return false;
  const byInitial = left.given.length === 1 || right.given.length === 1;
  return byInitial ? left.given[0] === right.given[0] : left.given === right.given;
}

/**
 * Auteurs à proposer. Les deux sources mêlent préfaciers et traducteurs aux auteurs : on ne garde que ceux du livre,
 * dans leur graphie corrigée. Sans auteur connu, seul le premier est fiable. `null` si rien ne correspond.
 */
export function crossAuthors(current: readonly Author[], names: readonly string[]): Author[] | null {
  const found = names.map((name) => splitAuthorName(name)).filter((author) => author.name !== '');
  const first = found[0];
  if (first === undefined) return null;
  if (current.length === 0) return [first];
  let matched = false;
  const crossed = current.map((author) => {
    const twin = found.find((candidate) => sameAuthor(author, candidate));
    if (!twin) return author;
    matched = true;
    // Des initiales à la place du prénom (ou l'inverse) ne sont pas une correction.
    return fold(twin.name) === fold(author.name) ? twin : author;
  });
  return matched ? crossed : null;
}
