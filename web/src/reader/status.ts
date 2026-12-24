import { ApiError, formatError } from '../api';
import { t } from '../i18n/language';

export type ReaderStatus =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'signed-out' }
  | { kind: 'error'; message: string };

/** Erreur dont le message est destiné au lecteur. */
export class BookError extends Error {}

/** État à afficher après un échec ; une erreur imprévue est aussi écrite dans la console. */
export function statusOfError(error: unknown): ReaderStatus {
  if (error instanceof ApiError && error.status === 401) return { kind: 'signed-out' };
  console.error(error);
  const known = error instanceof ApiError || error instanceof BookError;
  return { kind: 'error', message: known ? formatError(error) : t('reader.cannotDisplay') };
}
