import type { Author } from '../epub/types.js';
import type { BookRecord } from '../repos/books.js';
import { crossAuthors, fold, sameAuthor, sameLanguage, toIsbn13 } from './text.js';
import type { CoverProposal, EnrichSource, Proposal, ProposalField, ProposalValues, SourceMatch } from './types.js';

export interface SourcedMatch {
  source: EnrichSource;
  match: SourceMatch;
}

export type CurrentBook = Pick<BookRecord, ProposalField | 'cover_path'>;

/** Plafond quand la valeur dépend de l'édition alors que seuls titre et auteur concordent, ou que les sources se contredisent. */
const UNSURE = 50;

interface Option<T> {
  value: T;
  source: EnrichSource;
  confidence: number;
}

/** Même texte à la casse près. Une fiche tout en minuscules ou tout en majuscules reste à corriger. */
function sameText(current: string, value: string): boolean {
  if (current === value) return true;
  const careless = current === current.toLowerCase() || current === current.toUpperCase();
  return !careless && current.toLowerCase() === value.toLowerCase();
}

/** Options d'un champ, la plus sûre d'abord (à égalité, l'ordre des sources est conservé). */
function options<T>(matches: readonly SourcedMatch[], pick: (match: SourceMatch) => T | null, confidence: (match: SourceMatch) => number): Option<T>[] {
  return matches
    .flatMap(({ source, match }) => {
      const value = pick(match);
      return value === null ? [] : [{ value, source, confidence: confidence(match) }];
    })
    .sort((a, b) => b.confidence - a.confidence);
}

const forWork = (match: SourceMatch) => match.confidence;
const forEdition = (match: SourceMatch) => (match.kind === 'isbn' ? match.confidence : Math.min(match.confidence, UNSURE));

/** Première option, plafonnée si une autre source la contredit ; rien si une source confirme la valeur actuelle. */
function choose<T>(current: T | null, found: Option<T>[], same: (current: T, value: T) => boolean, contested = false): Option<T> | null {
  const best = found[0];
  if (!best || (current !== null && found.some((option) => same(current, option.value)))) return null;
  const disputed = contested && found.some((option) => !same(best.value, option.value) && !same(option.value, best.value));
  return disputed ? { ...best, confidence: Math.min(best.confidence, UNSURE) } : best;
}

function chooseDate(current: string | null, matches: readonly SourcedMatch[]): Option<string> | null {
  const found = options(matches, (match) => match.publishedDate, forEdition);
  const sameYear = (a: string, b: string) => a.slice(0, 4) === b.slice(0, 4);
  const best = choose(null, found, sameYear, true);
  if (!best) return null;
  const precise = found
    .filter((option) => option.confidence >= best.confidence && sameYear(option.value, best.value))
    .reduce((kept, option) => (option.value.length > kept.value.length ? { ...option, confidence: best.confidence } : kept), best);
  if (current === null) return precise;
  const confirmed = found.some((option) => sameYear(option.value, current)) && !sameYear(precise.value, current);
  return confirmed || current.startsWith(precise.value) ? null : precise;
}

/**
 * Différences entre la fiche et les notices trouvées, une proposition par champ. Ne propose rien de déjà juste :
 * la valeur actuelle confirmée par une source n'est pas remise en cause par l'autre.
 */
export function buildProposals(book: CurrentBook, matches: readonly SourcedMatch[]): Proposal[] {
  const proposals: Proposal[] = [];
  function add<Field extends ProposalField>(field: Field, option: Option<ProposalValues[Field]> | null): void {
    if (option) proposals.push({ field, ...option } as unknown as Proposal);
  }

  add('title', choose(book.title, options(matches, (match) => match.title, forWork), sameText));

  const authors = matches
    .flatMap(({ source, match }) => {
      const crossed = crossAuthors(book.authors, match.authors);
      if (crossed) return [{ value: crossed, source, confidence: match.confidence }];
      const first = crossAuthors([], match.authors);
      return first ? [{ value: first, source, confidence: Math.min(match.confidence, UNSURE) }] : [];
    })
    .sort((a, b) => b.confidence - a.confidence);
  const names = (list: Author[]) => list.map((author) => author.name).join('; ');
  const samePeople = (a: Author[], b: Author[]) => a.length === b.length && a.every((author, i) => sameAuthor(author, b[i] ?? author));
  add(
    'authors',
    book.authors.length > 0
      ? choose(book.authors, authors, (a, b) => sameText(names(a), names(b)))
      : choose(null, authors, samePeople, true),
  );

  const sameName = (a: string, b: string) => fold(a) === fold(b);
  const seriesFound = options(matches, (match) => match.series, (match) => match.seriesConfidence);
  const series = choose(book.series, seriesFound, sameName, true);
  add('series', series);
  const seriesName = series?.value ?? book.series;
  const volumes = options(
    matches.filter(({ match }) => match.series !== null && seriesName !== null && sameName(match.series, seriesName)),
    (match) => match.seriesIndex,
    (match) => match.seriesConfidence,
  );
  const volume = choose(book.series_index, volumes, (a, b) => a === b, true);
  // Le tome vaut dans la série proposée : si elle diffère de l'actuelle, il ne doit pas être retenu sans elle.
  const otherSeries = series !== null && book.series !== null;
  add('series_index', volume && { ...volume, confidence: Math.min(volume.confidence, otherSeries ? UNSURE : (series?.confidence ?? 100)) });

  add('language', choose(book.language, options(matches, (match) => match.language, forEdition), sameLanguage, true));
  // L'ISBN de l'EPUB fait foi : trouvé par le titre, celui d'une autre édition ne le remplace pas.
  if (book.isbn === null) {
    add('isbn', choose(null, options(matches, (match) => match.isbn, forEdition), (a, b) => toIsbn13(a) === toIsbn13(b), true));
  }
  add('publisher', choose(book.publisher, options(matches, (match) => match.publisher, forEdition), sameName));
  add('published_date', chooseDate(book.published_date, matches));
  const descriptions = options(matches, (match) => match.description, forWork).sort(
    (a, b) => b.confidence - a.confidence || b.value.length - a.value.length,
  );
  add('description', choose(book.description, descriptions, sameName));
  return proposals;
}

/** Couvertures proposées, la plus sûre d'abord ; aucune si le livre en a déjà une. */
export function buildCovers(book: CurrentBook, matches: readonly SourcedMatch[]): CoverProposal[] {
  if (book.cover_path !== null) return [];
  return options(matches, (match) => match.coverUrl, forEdition).map(({ source, confidence }) => ({ source, confidence }));
}
