import type { Request } from 'express';
import { negotiateLanguage, parseLanguageChoice, type LanguageCode } from './languages.js';

/** Langue du compte connecté ; en « Automatique » ou sans compte, celle du serveur (`DEFAULT_LANGUAGE`). */
export function accountLanguage(req: Request, defaultLanguage: LanguageCode): LanguageCode {
  const choice = parseLanguageChoice(req.user?.language);
  return choice === 'auto' ? defaultLanguage : choice;
}

/** Langue des erreurs : celle du compte, sinon `Accept-Language`, sinon celle du serveur (une liseuse n'annonce rien). */
export function errorLanguage(req: Request, defaultLanguage: LanguageCode): LanguageCode {
  return accountLanguage(req, negotiateLanguage(req.acceptsLanguages()) ?? defaultLanguage);
}
