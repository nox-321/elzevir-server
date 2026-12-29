import { t } from './i18n/language';

export type Route =
  | { kind: 'library'; shelfId: number | null }
  | { kind: 'shelves' }
  | { kind: 'highlights'; onlyBook: number | null }
  | { kind: 'statistics' }
  | { kind: 'trash' }
  | { kind: 'corrections' }
  | { kind: 'duplicates' }
  | { kind: 'offline' }
  | { kind: 'application' }
  | { kind: 'share'; shareId: string | null; problem: 'lost' | 'full' | null }
  | { kind: 'settings'; pairing?: true }
  | { kind: 'module'; moduleId: string }
  | { kind: 'book'; bookId: number }
  | { kind: 'edit'; bookId: number }
  | { kind: 'enrich'; bookId: number };

function parseId(raw: string | null | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Route d'une adresse interne ; toute adresse inconnue mène à la bibliothèque. */
export function parseRoute(pathname: string, search: string): Route {
  if (pathname === '/shelves') return { kind: 'shelves' };
  if (pathname === '/highlights') return { kind: 'highlights', onlyBook: parseId(new URLSearchParams(search).get('book')) };
  if (pathname === '/statistics') return { kind: 'statistics' };
  if (pathname === '/trash') return { kind: 'trash' };
  if (pathname === CORRECTIONS_PATH) return { kind: 'corrections' };
  if (pathname === DUPLICATES_PATH) return { kind: 'duplicates' };
  if (pathname === OFFLINE_PATH) return { kind: 'offline' };
  if (pathname === APPLICATION_PATH) return { kind: 'application' };
  if (pathname === SHARE_PATH) {
    const params = new URLSearchParams(search);
    const problem = params.get('problem');
    return { kind: 'share', shareId: params.get('id'), problem: problem === 'full' || problem === 'lost' ? problem : null };
  }
  if (pathname === '/settings') {
    return new URLSearchParams(search).get('open') === 'pairing' ? { kind: 'settings', pairing: true } : { kind: 'settings' };
  }
  const moduleId = /^\/modules\/([a-z0-9][a-z0-9-]*)\/?$/.exec(pathname)?.[1];
  if (moduleId !== undefined) return { kind: 'module', moduleId };
  const book = /^\/books\/(\d+)(?:\/(edit|enrich))?$/.exec(pathname);
  const bookId = parseId(book?.[1]);
  if (bookId !== null) return { kind: (book?.[2] as 'edit' | 'enrich' | undefined) ?? 'book', bookId };
  return { kind: 'library', shelfId: parseId(new URLSearchParams(search).get('shelf')) };
}

/** Modifications faites sur les liseuses, à accepter ou à ignorer. */
export const CORRECTIONS_PATH = '/corrections';

/** Livres qui semblent être le même, à fusionner ou à garder séparés. */
export const DUPLICATES_PATH = '/duplicates';

/** Livres gardés sur cet appareil. */
export const OFFLINE_PATH = '/offline';

/** Installation sur cet appareil. */
export const APPLICATION_PATH = '/application';

/** Fichiers partagés par une autre application ; aussi l'action de `share_target` dans `manifest.webmanifest`. */
export const SHARE_PATH = '/share';

/** Réglages, avec l'association d'une liseuse dépliée. */
export const PAIRING_PATH = '/settings?open=pairing';

export function libraryPath(shelfId: number | null): string {
  return shelfId === null ? '/' : `/?shelf=${shelfId}`;
}

export function highlightsPath(bookId: number | null): string {
  return bookId === null ? '/highlights' : `/highlights?book=${bookId}`;
}

export function modulePath(moduleId: string): string {
  return `/modules/${moduleId}`;
}

export function bookPath(bookId: number): string {
  return `/books/${bookId}`;
}

export function editPath(bookId: number): string {
  return `/books/${bookId}/edit`;
}

export function enrichPath(bookId: number): string {
  return `/books/${bookId}/enrich`;
}

/** Page à part, avec sa propre politique de sécurité : on y va par un vrai lien, pas par l'historique de l'application. */
export function readPath(bookId: number): string {
  return `/books/${bookId}/read`;
}

/** Livre désigné par l'adresse du lecteur. */
export function parseReadPath(pathname: string): number | null {
  return parseId(/^\/books\/(\d+)\/read\/?$/.exec(pathname)?.[1]);
}

/** `moduleTitle` : titre du panneau affiché, connu une fois les modules lus. */
export function pageTitle(route: Route, moduleTitle?: string): string {
  switch (route.kind) {
    case 'shelves':
      return t('page.shelves');
    case 'highlights':
      return t('page.highlights');
    case 'statistics':
      return t('page.statistics');
    case 'trash':
      return t('page.trash');
    case 'corrections':
      return t('page.corrections');
    case 'duplicates':
      return t('page.duplicates');
    case 'offline':
      return t('page.offline');
    case 'application':
      return t('page.application');
    case 'share':
      return t('page.share');
    case 'settings':
      return t('page.settings');
    case 'module':
      return moduleTitle === undefined ? t('page.moduleUnknown') : t('page.module', { title: moduleTitle });
    case 'book':
      return t('page.book');
    case 'edit':
      return t('page.edit');
    case 'enrich':
      return t('page.enrich');
    case 'library':
      return t('page.library');
  }
}
