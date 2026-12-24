import { splitAuthorName } from '../epub/normalize.js';
import { readTitle, sameAuthor, sameLanguage, toIsbn13, type TitleReading } from './text.js';
import type { BookQuery, Candidate, MatchKind, SourceMatch } from './types.js';

export const CONFIDENCE = {
  isbn: 95,
  /** L'ISBN concorde, mais ni le titre ni l'auteur : l'ISBN de l'EPUB est peut-être celui d'un autre livre. */
  isbnAlone: 60,
  titleAuthor: 75,
  titleAuthorClose: 65,
  title: 40,
  titleClose: 30,
} as const;

interface Scored {
  candidate: Candidate;
  reading: TitleReading;
  kind: MatchKind;
  confidence: number;
}

function scoreCandidate(book: BookQuery, candidate: Candidate, byIsbn: boolean): Scored | null {
  const reading = readTitle(candidate.title, candidate.subtitle, book);
  const authors = candidate.authors.map((name) => splitAuthorName(name));
  const authorMatches = book.authors.some((author) => authors.some((other) => sameAuthor(author, other)));

  if (byIsbn) {
    const isbn = book.isbn === null ? null : toIsbn13(book.isbn);
    if (candidate.isbns.length > 0 && (isbn === null || !candidate.isbns.includes(isbn))) return null;
    const agrees = reading.rank > 0 || authorMatches;
    // Google omet parfois l'ISBN de la notice : le titre ou l'auteur doit alors confirmer.
    if (!agrees && candidate.isbns.length === 0) return null;
    return { candidate, reading, kind: 'isbn', confidence: agrees ? CONFIDENCE.isbn : CONFIDENCE.isbnAlone };
  }

  if (reading.rank === 0) return null;
  if (book.language !== null && candidate.language !== null && !sameLanguage(book.language, candidate.language)) return null;
  if (book.authors.length > 0 && authors.length > 0 && !authorMatches) return null;
  const exact = reading.rank === 2;
  return authorMatches
    ? { candidate, reading, kind: 'title_author', confidence: exact ? CONFIDENCE.titleAuthor : CONFIDENCE.titleAuthorClose }
    : { candidate, reading, kind: 'title', confidence: exact ? CONFIDENCE.title : CONFIDENCE.titleClose };
}

function richness(book: BookQuery, { candidate }: Scored): number {
  const languageKnown = candidate.language !== null && book.language !== null;
  return (
    (languageKnown ? 4 : 0) +
    (candidate.description ? 2 : 0) +
    (candidate.coverUrl ? 1 : 0) +
    (candidate.isbns.length > 0 ? 1 : 0)
  );
}

/** Meilleure notice d'une source pour ce livre, complétée (série, description) par les autres notices de même confiance. */
export function selectMatch(book: BookQuery, candidates: readonly Candidate[], byIsbn: boolean): SourceMatch | null {
  const scored = candidates
    .map((candidate) => scoreCandidate(book, candidate, byIsbn))
    .filter((item) => item !== null)
    .sort((a, b) => b.confidence - a.confidence || richness(book, b) - richness(book, a));
  const best = scored[0];
  if (!best) return null;

  const peers = scored.filter((item) => item.confidence === best.confidence);
  const withSeries = [best, ...peers].find((item) => item.reading.series !== null);
  const volumes = new Set(peers.map((item) => item.reading.seriesIndex).filter((index) => index !== null));
  const seriesConfidence = Math.max(0, best.confidence - 10);
  const { candidate } = best;
  return {
    kind: best.kind,
    confidence: best.confidence,
    title: best.reading.title,
    series: withSeries?.reading.series ?? null,
    seriesIndex: withSeries?.reading.seriesIndex ?? null,
    // Des tomes différents sous le même titre : impossible de savoir lequel est le bon.
    seriesConfidence: volumes.size > 1 ? Math.min(seriesConfidence, 30) : seriesConfidence,
    authors: candidate.authors,
    language: candidate.language,
    isbn: candidate.isbns[0] ?? null,
    publisher: candidate.publisher,
    publishedDate: candidate.publishedDate,
    description: candidate.description ?? peers.find((item) => item.candidate.description)?.candidate.description ?? null,
    coverUrl: candidate.coverUrl,
  };
}
