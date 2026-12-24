import { FALLBACK_LANGUAGE, REFERENCE_LANGUAGE, getLanguage, type LanguageCode } from './languages.js';
import { fr } from './locales/fr.js';
import type { Message, MessageKey, ParamName, PlainKey } from './messages.js';

/** Texte dont la langue n'est choisie qu'à l'affichage. */
export type LocalizedText = (language: LanguageCode) => string;

type Param = string | number | LocalizedText;
type Params<Key extends MessageKey> = { [Name in ParamName<Key>]: Name extends 'count' ? number : Param };

const pluralRules = new Map<LanguageCode, Intl.PluralRules>();

function selectForm(message: Message, language: LanguageCode, count: unknown): string {
  if (typeof message === 'string') return message;
  let rules = pluralRules.get(language);
  if (!rules) {
    rules = new Intl.PluralRules(language);
    pluralRules.set(language, rules);
  }
  return message[rules.select(Number(count))] ?? message.other;
}

function render(language: LanguageCode, key: MessageKey, params: Partial<Record<string, Param>>): string {
  const source = [language, FALLBACK_LANGUAGE, REFERENCE_LANGUAGE].find((code) => getLanguage(code).messages[key] !== undefined);
  if (source === undefined) return key;
  const template = selectForm(getLanguage(source).messages[key] ?? key, source, params['count']);
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params[name];
    if (value === undefined) return placeholder;
    return typeof value === 'function' ? value(language) : String(value);
  });
}

/** Texte `key`, avec ses paramètres ; un paramètre peut être lui-même un texte à traduire. */
export function msg<Key extends MessageKey>(key: Key, ...params: [ParamName<Key>] extends [never] ? [] : [Params<Key>]): LocalizedText {
  return (language) => render(language, key, params[0] ?? {});
}

/** Vrai pour une clé posée par `issueKey`, faux pour un texte de zod. */
export function isMessageKey(value: string): value is PlainKey {
  return Object.hasOwn(fr, value);
}

/** Message d'un champ refusé par zod : une clé, traduite par `parseWith`. */
export function issueKey(key: PlainKey): string {
  return key;
}

/** Erreur dont le texte s'adresse à l'utilisateur. `message` reste en français, pour les journaux. */
export class LocalizedError extends Error {
  readonly text: LocalizedText;

  constructor(text: PlainKey | LocalizedText) {
    const localized: LocalizedText = typeof text === 'string' ? (language) => render(language, text, {}) : text;
    super(localized(REFERENCE_LANGUAGE));
    this.text = localized;
  }
}
