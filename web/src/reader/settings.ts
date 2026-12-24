export type ReaderFlow = 'paginated' | 'scrolled';

export interface ReaderSettings {
  /** Taille du texte, en pourcentage. */
  fontSize: number;
  flow: ReaderFlow;
}

export const FONT_SIZES: readonly number[] = [80, 90, 100, 110, 125, 140, 160, 180, 200];
export const DEFAULT_SETTINGS: ReaderSettings = { fontSize: 100, flow: 'paginated' };

const STORAGE_KEY = 'elzevir.reader';

function readStored(raw: string | null): Partial<Record<keyof ReaderSettings, unknown>> | null {
  try {
    return JSON.parse(raw ?? 'null') as Partial<Record<keyof ReaderSettings, unknown>> | null;
  } catch {
    return null;
  }
}

/** Toute valeur absente ou inconnue revient au réglage par défaut. */
export function parseSettings(raw: string | null): ReaderSettings {
  const stored = readStored(raw);
  const fontSize = FONT_SIZES.find((size) => size === stored?.fontSize) ?? DEFAULT_SETTINGS.fontSize;
  return { fontSize, flow: stored?.flow === 'scrolled' ? 'scrolled' : 'paginated' };
}

/** Taille voisine ; inchangée au bout de l'échelle. */
export function stepFontSize(current: number, direction: -1 | 1): number {
  return FONT_SIZES[FONT_SIZES.indexOf(current) + direction] ?? current;
}

export function loadSettings(): ReaderSettings {
  try {
    return parseSettings(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: ReaderSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // localStorage indisponible : les réglages valent pour cette page seulement.
  }
}
