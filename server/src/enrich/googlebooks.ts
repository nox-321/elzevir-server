import { SourceError, fetchJson, type CoverUrlCheck, type Fetch } from './http.js';
import { asArray, asObject, asObjects } from './json.js';
import { MAX_NAME, MAX_TITLE, cleanDescription, cleanLanguage, cleanText, normalizeDate, toIsbn13 } from './text.js';
import type { BookQuery, Candidate } from './types.js';

export interface GoogleBooksOptions {
  baseUrl: string;
  coversUrl: string;
  apiKey: string;
}

const FIELDS =
  'totalItems,items(volumeInfo(title,subtitle,authors,publisher,publishedDate,description,language,industryIdentifiers,imageLinks/thumbnail))';

/** Vignette de la notice, en https ; `null` si elle ne vient pas de l'hôte attendu. */
function coverUrl(value: unknown, coversUrl: string): string | null {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  const allowed = new URL(coversUrl);
  // Google donne encore des adresses en http.
  if (url.protocol === 'http:' && allowed.protocol === 'https:') url.protocol = 'https:';
  url.searchParams.delete('edge');
  return url.origin === allowed.origin ? url.href : null;
}

export function parseGoogleBooks(data: unknown, options: Pick<GoogleBooksOptions, 'coversUrl'>): Candidate[] {
  const root = asObject(data);
  if (root === null || (typeof root['totalItems'] !== 'number' && !Array.isArray(root['items']))) {
    throw new SourceError('invalid', 'réponse inattendue');
  }
  return asObjects(root['items']).flatMap((item): Candidate[] => {
    const info = asObject(item['volumeInfo']);
    const title = cleanText(info?.['title'], MAX_TITLE);
    if (info === null || title === null) return [];
    const isbns = asObjects(info['industryIdentifiers']).map(({ identifier }) => (typeof identifier === 'string' ? toIsbn13(identifier) : null));
    return [
      {
        title,
        subtitle: cleanText(info['subtitle'], MAX_TITLE),
        authors: asArray(info['authors'])
          .map((name) => cleanText(name, MAX_NAME)?.replace(/[,;\s]+$/, '') || null)
          .filter((name) => name !== null),
        language: cleanLanguage(info['language']),
        isbns: [...new Set(isbns.filter((isbn) => isbn !== null))],
        publisher: cleanText(info['publisher'], MAX_NAME),
        publishedDate: normalizeDate(info['publishedDate']),
        description: cleanDescription(info['description']),
        coverUrl: coverUrl(asObject(info['imageLinks'])?.['thumbnail'], options.coversUrl),
      },
    ];
  });
}

async function search(fetchFn: Fetch, options: GoogleBooksOptions, q: string, extra: Record<string, string>, signal: AbortSignal): Promise<Candidate[]> {
  // `country` évite l'échec de la géolocalisation quand la requête vient d'un serveur.
  const query = new URLSearchParams({ q, printType: 'books', country: 'FR', maxResults: '10', fields: FIELDS, ...extra });
  // La clé passe par un en-tête : dans l'adresse, elle finirait dans des journaux.
  const data = await fetchJson(fetchFn, `${options.baseUrl}/books/v1/volumes?${query}`, { 'X-goog-api-key': options.apiKey }, signal);
  return parseGoogleBooks(data, options);
}

export function findGoogleBooksByIsbn(fetchFn: Fetch, options: GoogleBooksOptions, isbn: string, signal: AbortSignal): Promise<Candidate[]> {
  return search(fetchFn, options, `isbn:${isbn}`, {}, signal);
}

export function searchGoogleBooks(fetchFn: Fetch, options: GoogleBooksOptions, book: BookQuery, signal: AbortSignal): Promise<Candidate[]> {
  const quote = (text: string) => `"${text.replace(/["\\]/g, ' ').trim()}"`;
  // Nom de famille seul : « J.R.R. Tolkien » ne trouve pas « John Ronald Reuel Tolkien ». Le tri se fait sur la réponse.
  const surname = book.authors[0]?.file_as.split(',')[0]?.trim();
  const terms = [`intitle:${quote(book.title)}`, ...(surname ? [`inauthor:${quote(surname)}`] : [])];
  const language: Record<string, string> = book.language === null ? {} : { langRestrict: book.language.slice(0, 2) };
  return search(fetchFn, options, terms.join(' '), language, signal);
}

export function googleCoverCheck(coversUrl: string): CoverUrlCheck {
  const { origin } = new URL(coversUrl);
  return (url) => url.origin === origin;
}
