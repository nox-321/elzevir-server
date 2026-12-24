import {
  negotiateLanguage,
  parseLanguageChoice,
  REFERENCE_LANGUAGE,
  type LanguageChoice,
  type LanguageCode,
} from './languages';
import type { MessageKey } from './messages';
import { translate, type TranslateArgs } from './translate';

/** Dernier réglage de compte connu : la page s'ouvre dans la bonne langue sans attendre le serveur. */
const LANGUAGE_STORAGE_KEY = 'elzevir.language';

let currentChoice: LanguageChoice = 'auto';
/** Langue de référence jusqu'à `startLanguageSync`. */
let currentLanguage: LanguageCode = REFERENCE_LANGUAGE;
const listeners = new Set<() => void>();

/** Langue affichée, « Automatique » résolu. */
export function getLanguage(): LanguageCode {
  return currentLanguage;
}

function applyLanguage(): void {
  currentLanguage = currentChoice === 'auto' ? negotiateLanguage(navigator.languages) : currentChoice;
  document.documentElement.lang = currentLanguage;
  listeners.forEach((listener) => listener());
}

/** À appeler une fois au démarrage : reprend le dernier réglage connu et suit la langue du navigateur en direct. */
export function startLanguageSync(): void {
  try {
    currentChoice = parseLanguageChoice(window.localStorage.getItem(LANGUAGE_STORAGE_KEY) ?? undefined);
  } catch {
    // localStorage indisponible
  }
  applyLanguage();
  window.addEventListener('languagechange', applyLanguage);
}

/** Applique le réglage du compte ; sans compte (`undefined`), celui du navigateur. */
export function setLanguageChoice(choice: LanguageChoice | undefined): void {
  currentChoice = parseLanguageChoice(choice);
  try {
    if (choice === undefined) window.localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    else window.localStorage.setItem(LANGUAGE_STORAGE_KEY, choice);
  } catch {
    // localStorage indisponible : le réglage sera relu sur le serveur.
  }
  applyLanguage();
}

export function subscribeToLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Traduction hors d'un composant ; dans un composant, `useTranslate` suit en plus les changements de langue. */
export function t<Key extends MessageKey>(key: Key, ...params: TranslateArgs<Key>): string {
  return translate(currentLanguage, key, ...params);
}
