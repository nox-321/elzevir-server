/** Formats proposés dans les réglages ; `auto` suit la langue. Mêmes listes dans `server/src/lib/date-formats.ts`. */
export const DATE_FORMATS = ['auto', 'dmy', 'mdy', 'ymd'] as const;
export const TIME_FORMATS = ['auto', '24h', '12h'] as const;

export type DateFormat = (typeof DATE_FORMATS)[number];
export type TimeFormat = (typeof TIME_FORMATS)[number];

let currentDateFormat: DateFormat = 'auto';
let currentTimeFormat: TimeFormat = 'auto';

export function getDateFormat(): DateFormat {
  return currentDateFormat;
}

export function getTimeFormat(): TimeFormat {
  return currentTimeFormat;
}

/** Réglage reçu du serveur ; un format que cette page ne connaît pas vaut « Automatique ». */
export function parseDateFormat(raw: string | undefined): DateFormat {
  return DATE_FORMATS.find((known) => known === raw) ?? 'auto';
}

export function parseTimeFormat(raw: string | undefined): TimeFormat {
  return TIME_FORMATS.find((known) => known === raw) ?? 'auto';
}

/** Applique les réglages du compte présents dans `settings`. À appeler avant de redessiner : rien ne s'y abonne. */
export function setDateTimeFormats(settings: { date_format?: string; time_format?: string }): void {
  if (settings.date_format !== undefined) currentDateFormat = parseDateFormat(settings.date_format);
  if (settings.time_format !== undefined) currentTimeFormat = parseTimeFormat(settings.time_format);
}
