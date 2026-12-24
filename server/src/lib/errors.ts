import { LocalizedError, type LocalizedText } from '../i18n/text.js';
import type { PlainKey } from '../i18n/messages.js';

/** Erreur applicative portant un statut HTTP et un texte destiné à l'utilisateur, traduit à l'envoi de la réponse. */
export class HttpError extends LocalizedError {
  constructor(
    readonly status: number,
    text: PlainKey | LocalizedText,
    readonly details: Record<string, unknown> = {},
  ) {
    super(text);
    this.name = 'HttpError';
  }
}
