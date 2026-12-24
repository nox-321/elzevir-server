import { FALLBACK_LANGUAGE, getLanguageEntry, type LanguageCode } from './languages';
import type { Message, MessageKey, ParamName } from './messages';

type Params<Key extends MessageKey> = { [Name in ParamName<Key>]: Name extends 'count' ? number : string | number };
/** Paramètres à fournir avec une clé : aucun, ou tous ceux du texte. */
export type TranslateArgs<Key extends MessageKey> = [ParamName<Key>] extends [never] ? [] : [params: Params<Key>];

function selectForm(message: Message, language: LanguageCode, count: unknown): string {
  if (typeof message === 'string') return message;
  return message[new Intl.PluralRules(language).select(Number(count))] ?? message.other;
}

/** Texte dans la langue demandée, sinon en anglais. Les paramètres sont insérés tels quels : mettre en forme les nombres avant. */
export function translate<Key extends MessageKey>(language: LanguageCode, key: Key, ...params: TranslateArgs<Key>): string {
  const source = getLanguageEntry(language).messages[key] === undefined ? FALLBACK_LANGUAGE : language;
  const message = getLanguageEntry(source).messages[key];
  if (message === undefined) return key;
  const values: Partial<Record<string, string | number>> = params[0] ?? {};
  return selectForm(message, source, values['count']).replace(/\{(\w+)\}/g, (placeholder, name: string) => String(values[name] ?? placeholder));
}
