import type { z } from 'zod';
import { getLanguage, type LanguageCode } from '../i18n/languages.js';
import { isMessageKey, msg, type LocalizedText } from '../i18n/text.js';
import { HttpError } from './errors.js';

/** Détail d'un refus : texte joint par un `superRefine` (`params.text`), clé donnée par le schéma, sinon texte de zod. */
function issueDetail(issue: z.core.$ZodIssue, language: LanguageCode): string {
  const custom: unknown = issue.code === 'custom' ? issue.params?.['text'] : undefined;
  if (typeof custom === 'function') return (custom as LocalizedText)(language);
  if (isMessageKey(issue.message)) return msg(issue.message)(language);
  const detail = getLanguage(language).validation(issue as z.core.$ZodRawIssue);
  return (typeof detail === 'string' ? detail : detail?.message) ?? msg('validation.invalidValue')(language);
}

/** Premier défaut relevé par zod, à condition d'avoir gardé la valeur reçue (`reportInput`). */
export function firstIssue(error: z.ZodError): { field: string | null; detail: LocalizedText } {
  const issue = error.issues[0];
  return {
    field: issue && issue.path.length > 0 ? issue.path.map(String).join('.') : null,
    detail: issue ? (language) => issueDetail(issue, language) : msg('validation.invalidValue'),
  };
}

/** Valide `data` avec `schema` ; sinon lève une erreur 400 dont le texte désigne le champ fautif. */
export function parseWith<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  // Le texte est produit plus tard, dans la langue de la réponse : zod doit donc garder la valeur reçue.
  const result = schema.safeParse(data, { reportInput: true });
  if (result.success) return result.data;
  const { field, detail } = firstIssue(result.error);
  throw new HttpError(400, field ? msg('validation.field', { field, detail }) : msg('validation.request', { detail }));
}
