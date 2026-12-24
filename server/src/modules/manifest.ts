import { z } from 'zod';
import { issueKey, msg } from '../i18n/text.js';
import { firstIssue } from '../lib/validate.js';
import { ModuleFormatError } from './errors.js';

/** Version de l'interface offerte aux modules (`docs/MODULES.md`). */
export const MODULE_API = 1;
export const MODULE_TYPE = 'book-provider';
export const MANIFEST_NAME = 'elzevir-module.json';
export const ENTRY_NAME = 'index.js';

const settingSchema = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/, { message: issueKey('modules.settingKey') }),
  label: z.string().trim().min(1).max(100),
  type: z.enum(['text', 'secret']),
  required: z.boolean().default(false),
});

const manifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, { message: issueKey('modules.id') }),
  name: z.string().trim().min(1).max(80),
  version: z.string().trim().min(1).max(40),
  settings: z
    .array(settingSchema)
    .max(20)
    .refine((settings) => new Set(settings.map(({ key }) => key)).size === settings.length, { message: issueKey('modules.settingTwice') })
    .default([]),
});

export type ModuleSetting = z.infer<typeof settingSchema>;
/** Contenu utile de `elzevir-module.json` ; les champs inconnus sont ignorés. */
export type ModuleManifest = z.infer<typeof manifestSchema>;

export function parseManifest(text: string): ModuleManifest {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new ModuleFormatError('modules.manifestJson');
  }
  // Vérifiés d'abord : un module écrit pour une autre version du serveur peut aussi avoir d'autres champs.
  const { api, type } = (data ?? {}) as { api?: unknown; type?: unknown };
  if (api !== MODULE_API) throw new ModuleFormatError(msg('modules.api', { expected: MODULE_API, found: String(api).slice(0, 20) }));
  if (type !== MODULE_TYPE) throw new ModuleFormatError(msg('modules.type', { expected: MODULE_TYPE, found: String(type).slice(0, 40) }));
  const result = manifestSchema.safeParse(data, { reportInput: true });
  if (result.success) return result.data;
  const { field, detail } = firstIssue(result.error);
  throw new ModuleFormatError(msg('modules.manifestField', { field: field ?? MANIFEST_NAME, detail }));
}
