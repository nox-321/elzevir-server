import type { fr } from './locales/fr.js';

/** Formes d'un texte selon le nombre `count` ; `other` sert aussi aux catégories non fournies. */
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
export type Message = string | PluralForms;

/** Le français est la référence : ses clés sont celles de toutes les langues. */
export type MessageKey = keyof typeof fr;
export type Messages = { [Key in MessageKey]: (typeof fr)[Key] extends string ? string : PluralForms };

type Placeholder<Template> = Template extends `${string}{${infer Name}}${infer Rest}` ? Name | Placeholder<Rest> : never;

/** Paramètres `{nom}` d'un texte, lus dans la version française. */
export type ParamName<Key extends MessageKey> = Placeholder<
  (typeof fr)[Key] extends infer Entry ? (Entry extends string ? Entry : Entry[keyof Entry]) : never
>;

/** Clés dont le texte se suffit à lui-même. */
export type PlainKey = { [Key in MessageKey]: [ParamName<Key>] extends [never] ? Key : never }[MessageKey];
