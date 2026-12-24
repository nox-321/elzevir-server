import type { PlainKey } from '../i18n/messages.js';
import { msg, type LocalizedText } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';

/** Zip qui n'est pas un module acceptable. */
export class ModuleFormatError extends HttpError {
  constructor(reason: PlainKey | LocalizedText) {
    super(422, msg('modules.invalid', { reason: typeof reason === 'string' ? msg(reason) : reason }));
    this.name = 'ModuleFormatError';
  }
}
