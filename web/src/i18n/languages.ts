import { en } from './locales/en';
import { fr } from './locales/fr';
import type { Messages } from './messages';

interface Language {
  /** Nom de la langue, dans cette langue. */
  name: string;
  messages: Partial<Messages>;
}

/** Registre des langues. En ajouter une : son fichier dans `locales/` et une ligne ici (de même côté serveur). */
export const LANGUAGES = {
  fr: { name: 'Français', messages: fr },
  en: { name: 'English', messages: en },
} satisfies Record<string, Language>;

export type LanguageCode = keyof typeof LANGUAGES;
/** Réglage du compte : une langue, ou « Automatique ». */
export type LanguageChoice = 'auto' | LanguageCode;

export const LANGUAGE_CODES = Object.keys(LANGUAGES) as LanguageCode[];
/** Langue dont les textes font foi ; affichée tant que celle du navigateur n'a pas été lue. */
export const REFERENCE_LANGUAGE: LanguageCode = 'fr';
/** Langue affichée quand aucune de celles du navigateur n'est disponible, et des textes non traduits. */
export const FALLBACK_LANGUAGE: LanguageCode = 'en';

export function getLanguageEntry(code: LanguageCode): Language {
  return LANGUAGES[code];
}

/** Langue portant exactement ce code, sans tenir compte de la casse. */
function findLanguage(code: string): LanguageCode | null {
  return LANGUAGE_CODES.find((known) => known.toLowerCase() === code.toLowerCase()) ?? null;
}

/** Langue correspondant à une étiquette, de la plus précise à la plus générale : `pt-BR`, puis `pt`. */
export function matchLanguage(tag: string): LanguageCode | null {
  const subtags = tag.split('-');
  for (let length = subtags.length; length > 0; length -= 1) {
    const found = findLanguage(subtags.slice(0, length).join('-'));
    if (found) return found;
  }
  return null;
}

/** Première langue disponible parmi `tags`, par ordre de préférence, sinon l'anglais. */
export function negotiateLanguage(tags: readonly string[]): LanguageCode {
  for (const tag of tags) {
    const found = matchLanguage(tag);
    if (found) return found;
  }
  return FALLBACK_LANGUAGE;
}

/** Réglage reçu du serveur ; une langue que cette page ne connaît pas vaut « Automatique ». */
export function parseLanguageChoice(raw: string | undefined): LanguageChoice {
  return (raw !== undefined && findLanguage(raw)) || 'auto';
}
