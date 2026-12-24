import { SourceError, fetchJson, type CoverUrlCheck, type Fetch } from './http.js';
import { asArray, asObject, asObjects, type JsonObject } from './json.js';
import { MAX_NAME, MAX_TITLE, cleanDescription, cleanLanguage, cleanText, fold, normalizeDate, toIsbn13 } from './text.js';
import type { BookQuery, Candidate } from './types.js';

export interface OpenLibraryOptions {
  baseUrl: string;
  coversUrl: string;
}

const SEARCH_FIELDS = ['title', 'subtitle', 'language', 'publisher', 'publish_date', 'isbn', 'cover_i']
  .map((field) => `editions.${field}`)
  .concat('key', 'author_name', 'editions')
  .join(',');

function coverUrl(options: OpenLibraryOptions, id: unknown): string | null {
  // `default=false` : une erreur 404 plutôt qu'une image vide. L'identifiant -1 signifie « aucune ».
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? `${options.coversUrl}/b/id/${id}-L.jpg?default=false` : null;
}

function names(value: unknown): string[] {
  return asArray(value)
    .map((name) => cleanText(name, MAX_NAME))
    .filter((name) => name !== null);
}

function firstLanguage(value: unknown): string | null {
  for (const item of asArray(value)) {
    const code = typeof item === 'string' ? item : asObject(item)?.['key'];
    const language = cleanLanguage(typeof code === 'string' ? code.replace(/^\/languages\//, '') : null);
    if (language !== null) return language;
  }
  return null;
}

function isbns(...values: unknown[]): string[] {
  const found = values.flatMap(asArray).map((value) => (typeof value === 'string' ? toIsbn13(value) : null));
  return [...new Set(found.filter((isbn) => isbn !== null))];
}

/** Réponse de `/api/books?jscmd=details` (une notice d'édition par ISBN demandé). */
export function parseOpenLibraryEdition(data: unknown, isbn: string, options: OpenLibraryOptions): Candidate[] {
  const root = asObject(data);
  if (root === null) throw new SourceError('invalid', 'réponse inattendue');
  const entry = root[`ISBN:${isbn}`];
  if (entry === undefined) return [];
  const details = asObject(asObject(entry)?.['details']);
  if (details === null) throw new SourceError('invalid', 'réponse inattendue');
  const title = cleanText(details['title'], MAX_TITLE);
  if (title === null) return [];
  const description = details['description'];
  return [
    {
      title,
      subtitle: cleanText(details['subtitle'], MAX_TITLE),
      authors: names(asObjects(details['authors']).map((author) => author['name'])),
      language: firstLanguage(details['languages']),
      isbns: isbns([isbn], details['isbn_13'], details['isbn_10']),
      publisher: names(details['publishers'])[0] ?? null,
      publishedDate: normalizeDate(details['publish_date']),
      description: cleanDescription(asObject(description)?.['value'] ?? description),
      coverUrl: asArray(details['covers']).map((id) => coverUrl(options, id)).find((url) => url !== null) ?? null,
    },
  ];
}

/** Réponse de `/search.json` : pour chaque œuvre, l'édition qui répond le mieux à la recherche. */
export function parseOpenLibrarySearch(data: unknown, options: OpenLibraryOptions): Candidate[] {
  const root = asObject(data);
  if (root === null || !Array.isArray(root['docs'])) throw new SourceError('invalid', 'réponse inattendue');
  return asObjects(root['docs']).flatMap((work): Candidate[] => {
    const edition: JsonObject | undefined = asObjects(asObject(work['editions'])?.['docs'])[0];
    const title = cleanText(edition?.['title'], MAX_TITLE);
    if (!edition || title === null) return [];
    return [
      {
        title,
        subtitle: cleanText(edition['subtitle'], MAX_TITLE),
        authors: names(work['author_name']),
        language: firstLanguage(edition['language']),
        isbns: isbns(edition['isbn']),
        publisher: names(edition['publisher'])[0] ?? null,
        publishedDate: normalizeDate(asArray(edition['publish_date'])[0]),
        description: null,
        coverUrl: coverUrl(options, edition['cover_i']),
      },
    ];
  });
}

export async function findOpenLibraryByIsbn(fetchFn: Fetch, options: OpenLibraryOptions, isbn: string, signal: AbortSignal): Promise<Candidate[]> {
  const query = new URLSearchParams({ bibkeys: `ISBN:${isbn}`, format: 'json', jscmd: 'details' });
  return parseOpenLibraryEdition(await fetchJson(fetchFn, `${options.baseUrl}/api/books?${query}`, {}, signal), isbn, options);
}

export async function searchOpenLibrary(fetchFn: Fetch, options: OpenLibraryOptions, book: BookQuery, signal: AbortSignal): Promise<Candidate[]> {
  // Mots seuls : la recherche interprète la ponctuation. `q` trouve aussi les titres traduits, `title` non.
  const query = new URLSearchParams({ q: fold(book.title), fields: SEARCH_FIELDS, limit: '10' });
  const author = book.authors[0];
  if (author) query.set('author', fold(author.name));
  if (book.language !== null) query.set('lang', book.language.slice(0, 2));
  return parseOpenLibrarySearch(await fetchJson(fetchFn, `${options.baseUrl}/search.json?${query}`, {}, signal), options);
}

/** Lots de couvertures d'Open Library déposés sur archive.org (`olcovers12`, `l_covers_0010`). */
const COVER_ITEM = String.raw`(?:olcovers\d+|[sml]_covers_\d+)`;
const ARCHIVE_DOWNLOAD = new RegExp(String.raw`^/download/${COVER_ITEM}/`);
const ARCHIVE_STORAGE = new RegExp(String.raw`^(?:/view_archive\.php\?archive=)?/\d+/items/${COVER_ITEM}/`);

/**
 * Open Library range ses couvertures sur archive.org et y redirige : ces redirections-là sont suivies, pas le reste
 * d'archive.org, où chacun peut déposer des fichiers.
 */
export function openLibraryCoverCheck(coversUrl: string): CoverUrlCheck {
  const origin = new URL(coversUrl).origin;
  return (url, isFirst) => {
    if (url.origin === origin) return true;
    if (isFirst || url.protocol !== 'https:' || url.port !== '') return false;
    if (url.hostname === 'archive.org') return ARCHIVE_DOWNLOAD.test(url.pathname);
    return /^[a-z0-9-]+\.(?:us|ca)\.archive\.org$/.test(url.hostname) && ARCHIVE_STORAGE.test(url.pathname + url.search);
  };
}
