import type { ListedBook, SendDevice } from './api';
import { deviceLabel } from './backups';
import { t } from './i18n/language';

/** `pending` : marqué, pas encore parti. Il l'emporte sur `present` : un livre déjà sur la liseuse peut être renvoyé. */
export type SendState = 'pending' | 'present' | 'absent';

export function sendState(book: Pick<ListedBook, 'sync_enabled' | 'on_device'>): SendState {
  if (book.sync_enabled) return 'pending';
  return book.on_device ? 'present' : 'absent';
}

/** Libellé du bouton d'envoi, selon l'état du livre. */
export const SEND_LABELS = {
  pending: 'device.cancel',
  present: 'device.resend',
  absent: 'device.send',
} as const satisfies Record<SendState, string>;

/** Liseuses visées ; `null` : toutes. */
export type SendChoice = readonly number[] | null;

/** Liseuses reconnues du compte et dernier choix : la question ne se pose qu'à partir de deux. */
export interface SendOptions {
  devices: readonly SendDevice[];
  choice: SendChoice;
}

export const NO_SEND_OPTIONS: SendOptions = { devices: [], choice: null };

export function asksDevice(devices: readonly SendDevice[]): boolean {
  return devices.length > 1;
}

type Sent = Pick<ListedBook, 'sync_enabled' | 'send_targets'>;

export function pendingIds(book: Pick<ListedBook, 'send_targets'>): number[] {
  return book.send_targets.filter(({ pending }) => pending).map(({ id }) => id);
}

/** Marqué sans liseuse désignée (avant leur association, ou avant la 1.5.2) : la première qui se synchronise le prend. */
export function isFirstServed(book: Sent): boolean {
  return book.sync_enabled && pendingIds(book).length === 0;
}

/** Vrai si l'envoi demandé est déjà prévu en entier. */
export function isAlreadyPending(book: Sent, choice: SendChoice, devices: readonly SendDevice[]): boolean {
  if (!asksDevice(devices)) return book.sync_enabled;
  const pending = pendingIds(book);
  return (choice ?? devices.map(({ id }) => id)).every((id) => pending.includes(id));
}

/** Noms à afficher ; deux liseuses de même nom sont distinguées par leur modèle. */
export function deviceNames(devices: readonly SendDevice[]): Map<number, string> {
  const sources = devices.map(({ id, name, model }) => ({ id, source: { device: name, device_id: String(id), name, model } }));
  return new Map(sources.map(({ id, source }) => [id, deviceLabel(source, sources.map((other) => other.source))]));
}

/** « À envoyer à la liseuse », ou le nom de celles qui l'attendent quand il y a le choix. */
export function pendingLabel(book: Sent, devices: readonly SendDevice[]): string {
  const names = deviceNames(devices);
  const pending = pendingIds(book).flatMap((id) => names.get(id) ?? []);
  return asksDevice(devices) && pending.length > 0 ? t('send.pendingOn', { devices: pending.join(', ') }) : t('device.pending');
}
