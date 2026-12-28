import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { issueKey, msg, type LocalizedText } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import { slugify } from '../lib/slug.js';
import { MAX_PINNED_BACKUPS, type BackupsRepo } from '../repos/backups.js';
import { userId } from './books.js';
import { countUpload, createDeviceRouter, currentUserId, deviceFields, readIdentity, requireJson, type DeviceRouterDeps } from './device.js';

const MAX_BODY = '1mb';
const MAX_FILES = 40;
const MAX_FILE_NAME = 120;
const MAX_DEPTH = 32;

/** Chemin relatif de trois segments au plus ; ni `..`, ni segment vide ou commençant par un point. */
const FILE_NAME = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*(\/[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*){0,2}$/;

export interface BackupsRouterDeps extends DeviceRouterDeps {
  backups: BackupsRepo;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Défaut d'une valeur issue de `JSON.parse`, ou `null`. La récursion s'arrête à `MAX_DEPTH`. */
function findDefect(value: unknown, depth = 1): LocalizedText | null {
  // `1e999` devient l'infini, que JSON ne sait pas réécrire : il serait remplacé par `null` sans prévenir.
  if (typeof value === 'number' && !Number.isFinite(value)) return msg('backup.numberOutOfRange');
  if (typeof value !== 'object' || value === null) return null;
  if (depth > MAX_DEPTH) return msg('backup.tooDeep', { max: MAX_DEPTH });
  for (const child of Object.values(value)) {
    const defect = findDefect(child, depth + 1);
    if (defect) return defect;
  }
  return null;
}

function findFilesDefect(files: Record<string, unknown>): LocalizedText | null {
  const entries = Object.entries(files);
  if (entries.length < 1 || entries.length > MAX_FILES) return msg('backup.fileCount', { max: MAX_FILES });
  for (const [name, content] of entries) {
    if (name.length > MAX_FILE_NAME || !FILE_NAME.test(name)) return msg('backup.fileName');
    const defect = isPlainObject(content) ? findDefect(content) : msg('backup.objectExpected');
    if (defect) return msg('backup.fileDefect', { name, defect });
  }
  return null;
}

// `z.custom` et non `z.record` : la table est conservée telle quelle, sans clé écartée en silence (`__proto__`).
const backupSchema = z.strictObject({
  format: z.literal(1),
  ...deviceFields,
  koreader_version: z.string().min(1).max(40),
  files: z.custom<Record<string, unknown>>(isPlainObject, { message: issueKey('backup.objectExpected') }).superRefine((files, ctx) => {
    const defect = findFilesDefect(files);
    if (defect) ctx.addIssue({ code: 'custom', params: { text: defect } });
  }),
});

const changeSchema = z
  .strictObject({
    /** Vide : sans nom. */
    label: z.string().trim().max(40).regex(/^[^\p{C}]*$/u, { message: issueKey('backup.label') }).optional(),
    pinned: z.boolean().optional(),
  })
  .refine((change) => Object.keys(change).length > 0);

function backupId(req: Request): number {
  const raw = String(req.params['id'] ?? '');
  const id = /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(id)) throw new HttpError(404, 'backup.notFound');
  return id;
}

/** Gestion de ses sauvegardes depuis le site, sous `/api/backups`. */
export function createWebBackupsRouter({ backups }: Pick<BackupsRouterDeps, 'backups'>): Router {
  const router = Router();

  router.get('/', (req, res) => {
    res.json(backups.listWithFiles(userId(req)));
  });

  router.get('/:id/file', (req, res) => {
    const id = backupId(req);
    const backup = backups.find(userId(req), id);
    const content = backups.findContent(userId(req), id);
    if (!backup || content === undefined) throw new HttpError(404, 'backup.notFound');
    const date = new Date(backup.created_at * 1000).toISOString().slice(0, 10);
    // `slugify` ne laisse que des lettres, des chiffres et des tirets : le nom vient de la liseuse.
    res.setHeader('Content-Disposition', `attachment; filename="elzevir-${slugify(backup.name ?? backup.device)}-${date}.json"`);
    res.setHeader('Cache-Control', 'no-store');
    res.type('application/json').send(content);
  });

  router.patch('/:id', (req, res) => {
    const { label, pinned } = parseWith(changeSchema, req.body);
    const changed = backups.update(userId(req), backupId(req), { label: label === '' ? null : label, pinned });
    if (changed === undefined) throw new HttpError(404, 'backup.notFound');
    if (changed === 'full') throw new HttpError(409, msg('backup.tooManyPinned', { max: MAX_PINNED_BACKUPS }));
    res.json(changed);
  });

  // `?pinned=true` : la personne a confirmé en sachant la sauvegarde épinglée ; une autre page a pu l'épingler depuis.
  router.delete('/:id', (req, res) => {
    const removed = backups.remove(userId(req), backupId(req), req.query['pinned'] === 'true');
    if (removed === undefined) throw new HttpError(404, 'backup.notFound');
    if (removed === 'pinned') throw new HttpError(409, 'backup.pinned');
    res.status(204).end();
  });

  return router;
}

/** Sauvegardes des réglages de KOReader, sous `/device/backups`. */
export function createBackupsRouter({ backups, ...deps }: BackupsRouterDeps): Router {
  return createDeviceRouter(deps, 'backup.httpsRequired', (router) => {
    router.post(
      '/',
      countUpload(deps.uploadLimiter, 'backup.tooMany'),
      requireJson,
      express.json({ limit: MAX_BODY }),
      (req, res) => {
        const document = parseWith(backupSchema, req.body);
        const createdAt = Math.floor(Date.now() / 1000);
        const id = backups.create(currentUserId(req, deps.users), document, readIdentity(document), createdAt);
        res.status(201).json({ id, created_at: createdAt });
      },
    );

    router.get('/', (req, res) => {
      res.json(backups.list(userId(req)));
    });

    router.get('/:id', (req, res) => {
      const content = backups.findContent(userId(req), backupId(req));
      if (content === undefined) throw new HttpError(404, 'backup.notFound');
      res.type('application/json').send(content);
    });
  });
}
