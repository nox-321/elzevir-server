import type { BookStatus, ShelfRule } from './api';
import { getDateFormat, getTimeFormat, type DateFormat, type TimeFormat } from './dateFormats';
import { getLanguage, t } from './i18n/language';
import { parseDay } from './readingCalendar';

/** « 62 % », pour une valeur de 0 à 100. */
export function formatPercent(value: number): string {
  return t('format.percent', { value: Math.round(value) });
}

/** Date en chiffres ; `year` ou `day` peuvent manquer. */
function joinDate(format: Exclude<DateFormat, 'auto'>, { day, month, year }: { day?: string; month: string; year?: string }): string {
  const parts = format === 'ymd' ? [year, month, day] : format === 'mdy' ? [month, day, year] : [day, month, year];
  return parts.filter((part) => part !== undefined).join(format === 'ymd' ? '-' : '/');
}

function dayAndMonth(date: Date): { day: string; month: string } {
  return { day: String(date.getDate()).padStart(2, '0'), month: String(date.getMonth() + 1).padStart(2, '0') };
}

/** « 23/12/2026 », au format du compte. */
export function formatNumericDate(date: Date, format: DateFormat = getDateFormat()): string {
  if (format === 'auto') return date.toLocaleDateString(getLanguage(), { day: '2-digit', month: '2-digit', year: 'numeric' });
  return joinDate(format, { ...dayAndMonth(date), year: String(date.getFullYear()) });
}

/** « 23 décembre 2026 » : une date en toutes lettres suit toujours la langue, jamais le format du compte. */
export function formatLongDate(date: Date): string {
  return date.toLocaleDateString(getLanguage(), { day: 'numeric', month: 'long', year: 'numeric' });
}

/** « décembre », pour un mois de 1 à 12. */
export function formatMonth(month: number): string {
  return new Date(2024, month - 1, 1).toLocaleDateString(getLanguage(), { month: 'long' });
}

/** « 14 h 10 » ou « 2:10 PM », au format du compte. */
export function formatTime(date: Date, format: TimeFormat = getTimeFormat()): string {
  if (format === '12h') {
    const time = date.toLocaleTimeString(getLanguage(), { hour: 'numeric', minute: '2-digit', hourCycle: 'h12' });
    return time.replace(/\s/g, '\u00a0');
  }
  return t('time.24h', { hours: date.getHours(), minutes: String(date.getMinutes()).padStart(2, '0') });
}

/** Date de publication (`AAAA`, `AAAA-MM` ou `AAAA-MM-JJ`) au format du compte ; telle quelle en « Automatique ». */
export function formatPublishedDate(raw: string): string {
  const format = getDateFormat();
  const [, year, month, day] = /^(\d{4})-(\d{2})(?:-(\d{2})(?:[T ].*)?)?$/.exec(raw) ?? [];
  return format === 'auto' || !year || !month ? raw : joinDate(format, { day, month, year });
}

/** Date SQLite (`AAAA-MM-JJ HH:MM:SS`, en UTC) en chiffres ou en toutes lettres ; la valeur brute si elle est illisible. */
export function formatSqlDate(raw: string, style: 'numeric' | 'long'): string {
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return raw;
  return style === 'long' ? formatLongDate(parsed) : formatNumericDate(parsed);
}

/** Date d'une liseuse (`AAAA-MM-JJ`, heure facultative) en chiffres : déjà à l'heure du lecteur, sans conversion. */
export function formatDeviceDay(raw: string): string {
  return formatNumericDate(parseDay(raw));
}

/** « 12 min », « 3 h 05 ». */
export function formatDuration(seconds: number): string {
  if (seconds > 0 && seconds < 60) return t('duration.short');
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t('duration.minutes', { minutes });
  return t('duration.hours', { hours: formatNumber(Math.floor(minutes / 60)), minutes: String(minutes % 60).padStart(2, '0') });
}

export function formatNumber(value: number): string {
  return value.toLocaleString(getLanguage());
}

/** « Envoyé à la liseuse le 23/12/2026 ». */
export function formatSentAt(sentAt: string): string {
  return t('device.sentAt', { date: formatSqlDate(sentAt, 'numeric') });
}

/** « Reçu le 23/12/2026 ». */
export function formatTargetReceived(receivedAt: number): string {
  return t('send.received', { date: formatNumericDate(new Date(receivedAt * 1000)) });
}

/** « En attente depuis 10 h 12 », ou « depuis le 27/12/2026 » si la demande n'est pas du jour. */
export function formatPendingSince(queuedAt: number | null, now = new Date()): string {
  if (queuedAt === null) return t('send.pending');
  const date = new Date(queuedAt * 1000);
  return date.toDateString() === now.toDateString()
    ? t('send.pendingSince', { time: formatTime(date) })
    : t('send.pendingSinceDate', { date: formatNumericDate(date) });
}

/** « Sur Vivlio InkPad 4 · vu le 23/12/2026 ». */
export function formatSighting({ device, seen_at }: { device: string; seen_at: number }): string {
  return t('device.seenOn', { device, date: formatNumericDate(new Date(seen_at * 1000)) });
}

export function formatAuthors(authors: ReadonlyArray<{ name: string }>): string {
  return authors.length === 0 ? t('format.unknownAuthor') : authors.map((author) => author.name).join(', ');
}

export function formatSeries(book: { series: string | null; series_index: number | null }): string | null {
  if (!book.series) return null;
  return book.series_index === null ? book.series : t('book.seriesVolume', { series: book.series, index: book.series_index });
}

/** Met en majuscule la première lettre. */
export function capitalize(text: string): string {
  return text.charAt(0).toLocaleUpperCase(getLanguage()) + text.slice(1);
}

/** « 512 o », « 1,2 Mo ». */
export function formatFileSize(bytes: number): string {
  const format = (value: number) => value.toLocaleString(getLanguage(), { maximumFractionDigits: 1 });
  if (bytes < 1024) return t('format.bytes', { size: bytes });
  if (bytes < 1024 * 1024) return t('format.kilobytes', { size: format(bytes / 1024) });
  if (bytes < 1024 ** 3) return t('format.megabytes', { size: format(bytes / (1024 * 1024)) });
  return t('format.gigabytes', { size: format(bytes / 1024 ** 3) });
}

/** Nom d'une langue dans la langue affichée (« fr » → « Français ») ; le code lui-même s'il est inconnu. */
export function formatLanguage(code: string): string {
  try {
    const name = new Intl.DisplayNames([getLanguage()], { type: 'language' }).of(code) ?? code;
    return name === code ? code : capitalize(name);
  } catch {
    return code;
  }
}

/** « 23/12 », au format du compte. */
function formatDayMonth(date: Date): string {
  const format = getDateFormat();
  if (format === 'auto') return date.toLocaleDateString(getLanguage(), { day: '2-digit', month: '2-digit' });
  return joinDate(format, dayAndMonth(date));
}

/** Moment passé (epoch en secondes) : « aujourd'hui à 14 h 10 », « hier à… », « le 23/12 à… » (année si elle diffère, ou si le format la met en tête). */
export function formatMoment(epochSeconds: number, now: Date = new Date()): string {
  const date = new Date(epochSeconds * 1000);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const time = formatTime(date);
  if (date.toDateString() === now.toDateString()) return t('moment.today', { time });
  if (date.toDateString() === yesterday.toDateString()) return t('moment.yesterday', { time });
  const withYear = date.getFullYear() !== now.getFullYear() || getDateFormat() === 'ymd';
  return t('moment.date', { date: withYear ? formatNumericDate(date) : formatDayMonth(date), time });
}

/** Ancienneté (epoch en secondes) : « à l'instant », « il y a 5 minutes », « hier », « il y a 2 jours », « il y a 3 mois ». */
export function formatElapsed(epochSeconds: number, now: Date = new Date()): string {
  const date = new Date(epochSeconds * 1000);
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  // Une date future vient d'un écart d'horloge avec le serveur.
  if (minutes < 1) return t('elapsed.now');
  if (minutes < 60) return t('elapsed.minutes', { count: minutes });
  const midnight = (day: Date) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (days < 1) return t('elapsed.hours', { count: Math.floor(minutes / 60) });
  if (days === 1) return t('elapsed.yesterday');
  if (days < 31) return t('elapsed.days', { count: days });
  if (days < 365) return t('elapsed.months', { count: Math.floor(days / 30.5) });
  return t('elapsed.years', { count: Math.floor(days / 365) });
}

/** « En cours · 62 % » ; le pourcentage n'est donné que pour un livre en cours. */
export function formatStatus(status: BookStatus, progress: { percentage: number } | null): string {
  const label = t(`status.${status}`);
  return status === 'reading' && progress ? `${label} · ${formatPercent(progress.percentage * 100)}` : label;
}

/** « 1 livre », « 3 livres ». */
export function formatBookCount(count: number): string {
  return t('format.bookCount', { count });
}

/** « Automatique : Mer ou Océan, Terminé » */
export function formatShelfRule({ tags, author, series, language, status, format, rating }: ShelfRule): string {
  const criteria = [
    tags?.join(` ${t('shelves.ruleOr')} `),
    author,
    series,
    language && formatLanguage(language),
    status && t(`status.${status}`),
    format && t(`format.${format}`),
    rating && t('shelves.ruleRatingFrom', { count: rating }),
  ];
  return t('shelves.ruleSummary', { criteria: criteria.filter(Boolean).join(', ') });
}
