import { htmlToText, normalizeLanguage } from '../epub/normalize.js';
import type { BookFields } from '../repos/books.js';

/** Champs que KOReader permet de modifier, hors mots-clés et couverture. */
export const DEVICE_FIELDS = ['title', 'authors', 'series', 'series_index', 'language', 'description'] as const;
export type DeviceField = (typeof DEVICE_FIELDS)[number];

/** Valeurs venues d'une liseuse ; les auteurs y sont de simples noms. */
export interface DeviceValues {
  title?: string | null | undefined;
  authors?: string[] | null | undefined;
  series?: string | null | undefined;
  series_index?: number | null | undefined;
  language?: string | null | undefined;
  description?: string | null | undefined;
}

const spaces = (value: string): string => value.normalize('NFC').replace(/\s+/g, ' ').trim();

/**
 * Valeurs mises sous leur forme comparable, en JSON : deux écritures de la même chose (« fra » et « fr », résumé en HTML ou non)
 * sont égales. Une valeur vide ou qui n'a pas de sens est absente.
 */
export function comparable(values: DeviceValues): Partial<Record<DeviceField, string>> {
  const { title, authors, series, series_index: index, language, description } = values;
  const names = (authors ?? []).map(spaces).filter(Boolean);
  const clean: { [Field in DeviceField]: unknown } = {
    title: title && spaces(title),
    authors: names.length > 0 ? names : null,
    series: series && spaces(series),
    series_index: index,
    language: language && normalizeLanguage(language),
    description: description && htmlToText(description).normalize('NFC'),
  };
  return Object.fromEntries(Object.entries(clean).flatMap(([field, value]) => (value === null || value === undefined || value === '' ? [] : [[field, JSON.stringify(value)]])));
}

/** Valeurs actuelles d'une fiche, sous la même forme. */
export const currentValues = (fields: Omit<BookFields, 'sort_title'>): Partial<Record<DeviceField, string>> =>
  comparable({ ...fields, authors: fields.authors.map(({ name }) => name) });
