import { z } from 'zod';
import { en } from './locales/en.js';
import { fr } from './locales/fr.js';
import type { Messages } from './messages.js';

interface Language {
  messages: Partial<Messages>;
  /** Textes de zod pour les valeurs refusées. */
  validation: z.core.$ZodErrorMap;
}

/** Registre des langues. En ajouter une : son fichier dans `locales/` et une ligne ici (de même côté web). */
export const LANGUAGES = {
  fr: { messages: fr, validation: z.locales.fr().localeError },
  en: { messages: en, validation: z.locales.en().localeError },
} satisfies Record<string, Language>;

export type LanguageCode = keyof typeof LANGUAGES;
/** Réglage d'un compte : une langue, ou « Automatique ». */
export type LanguageChoice = 'auto' | LanguageCode;

export const LANGUAGE_CODES = Object.keys(LANGUAGES) as LanguageCode[];
/** Langue des journaux et de `Error.message`. */
export const REFERENCE_LANGUAGE: LanguageCode = 'fr';
/** Langue servie quand aucune des langues demandées n'est disponible, et des textes non traduits. */
export const FALLBACK_LANGUAGE: LanguageCode = 'en';

export function getLanguage(code: LanguageCode): Language {
  return LANGUAGES[code];
}

/** Langue portant exactement ce code, sans tenir compte de la casse. */
export function findLanguage(code: string): LanguageCode | null {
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

/** Première langue disponible parmi `tags`, par ordre de préférence, sinon l'anglais ; `null` sans préférence (vide ou `*`). */
export function negotiateLanguage(tags: readonly string[]): LanguageCode | null {
  const wanted = tags.filter((tag) => tag !== '*');
  if (wanted.length === 0) return null;
  for (const tag of wanted) {
    const found = matchLanguage(tag);
    if (found) return found;
  }
  return FALLBACK_LANGUAGE;
}

/** Réglage enregistré ; une langue retirée du registre vaut « Automatique ». */
export function parseLanguageChoice(raw: string | undefined): LanguageChoice {
  return (raw !== undefined && findLanguage(raw)) || 'auto';
}
