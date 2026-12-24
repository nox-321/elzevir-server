/** Réglages acceptés pour un compte, mis en forme par le front ; `auto` suit la langue. Mêmes listes dans `web/src/dateFormats.ts`. */
export const DATE_FORMATS = ['auto', 'dmy', 'mdy', 'ymd'] as const;
export const TIME_FORMATS = ['auto', '24h', '12h'] as const;

export type DateFormat = (typeof DATE_FORMATS)[number];
export type TimeFormat = (typeof TIME_FORMATS)[number];
