export type ComicFit = 'width' | 'height';
export type ReadingDirection = 'ltr' | 'rtl';

export interface ComicSettings {
  /** `null` : selon l'écran, la largeur en hauteur et la hauteur en largeur, pour voir la page entière ou presque. */
  fit: ComicFit | null;
  /** Sens choisi à la main, par livre ; les plus récents à la fin. */
  directions: ReadonlyArray<readonly [bookId: number, direction: ReadingDirection]>;
}

const STORAGE_KEY = 'elzevir.comic';
const MAX_DIRECTIONS = 200;

type Stored = Partial<Record<keyof ComicSettings, unknown>> | null;

function readStored(raw: string | null): Stored {
  try {
    return JSON.parse(raw ?? 'null') as Stored;
  } catch {
    return null;
  }
}

/** Toute valeur absente ou inconnue revient au réglage par défaut. */
export function parseComicSettings(raw: string | null): ComicSettings {
  const stored = readStored(raw);
  const fit = stored?.fit === 'width' || stored?.fit === 'height' ? stored.fit : null;
  const directions = Array.isArray(stored?.directions) ? (stored.directions as unknown[]) : [];
  return {
    fit,
    directions: directions.filter(
      (entry): entry is [number, ReadingDirection] => Array.isArray(entry) && Number.isInteger(entry[0]) && (entry[1] === 'ltr' || entry[1] === 'rtl'),
    ),
  };
}

export function withDirection(settings: ComicSettings, bookId: number, direction: ReadingDirection): ComicSettings {
  const others = settings.directions.filter(([id]) => id !== bookId);
  return { ...settings, directions: [...others, [bookId, direction] as const].slice(-MAX_DIRECTIONS) };
}

export function loadComicSettings(): ComicSettings {
  try {
    return parseComicSettings(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return parseComicSettings(null);
  }
}

export function saveComicSettings(settings: ComicSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // localStorage indisponible : les réglages valent pour cette page seulement.
  }
}
