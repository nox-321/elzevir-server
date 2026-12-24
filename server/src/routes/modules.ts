import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { AttemptLimiter } from '../auth/bruteforce.js';
import { confirmPassword } from '../auth/confirm.js';
import { msg } from '../i18n/text.js';
import { removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import { MAX_MODULE_ZIP_BYTES } from '../modules/archive.js';
import type { ModuleManager } from '../modules/manager.js';
import type { UsersRepo } from '../repos/users.js';
import { refuseUnreadableForm } from './books.js';

const installSchema = z.object({ password: z.string().min(1).max(1000) });

/** Un libellé plus long ne tiendrait pas dans la barre d'un téléphone. */
const MAX_MENU_LABEL = 12;

const changeSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    user_id: z.number().int().min(1).optional(),
    settings: z.record(z.string(), z.string().trim().max(2000)).optional(),
    menu: z.strictObject({ shown: z.boolean().optional(), label: z.string().trim().max(MAX_MENU_LABEL).optional() }).optional(),
  })
  .refine((change) => Object.keys(change).length > 0);

export interface ModulesRouterDeps {
  modules: ModuleManager;
  users: UsersRepo;
  limiter: AttemptLimiter;
  tmpDir: string;
}

/** Gestion des modules, à monter derrière `requireAdmin`. Installer du code redemande le mot de passe. */
export function createModulesRouter({ modules, users, limiter, tmpDir }: ModulesRouterDeps): Router {
  const router = Router();
  const receive = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, callback) => callback(null, tmpDir),
      filename: (_req, _file, callback) => callback(null, randomUUID()),
    }),
    limits: { fileSize: MAX_MODULE_ZIP_BYTES, files: 1, fields: 5, fieldSize: 4096 },
  }).single('file');

  function log(actor: string | undefined, message: string): void {
    process.stdout.write(`[modules] ${message} par « ${actor} ».\n`);
  }

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (_req, res) => {
    res.json({ enabled: modules.enabled, modules: modules.list() });
  });

  // Avant de lire le corps d'une demande qui serait refusée.
  router.use((_req, _res, next) => {
    if (!modules.enabled) throw new HttpError(403, 'modules.disabled');
    next();
  });

  router.post('/', receive, async (req, res) => {
    const file = req.file;
    try {
      const { password } = parseWith(installSchema, req.body ?? {});
      const admin = await confirmPassword({ users, limiter }, req, password);
      // Le rôle a pu être retiré pendant la réception du corps.
      if (admin.role !== 'admin') throw new HttpError(403, 'auth.adminOnly');
      if (!file) throw new HttpError(400, 'upload.missing');
      const installed = await modules.install(file.path, admin.id);
      log(admin.username, `« ${installed.id} » ${installed.version} ${installed.previous_version === null ? 'installé' : 'mis à jour'}`);
      res.status(installed.previous_version === null ? 201 : 200).json(installed);
    } finally {
      if (file) await removeQuiet(file.path);
    }
  });

  router.patch('/:id', async (req, res) => {
    const changed = await modules.configure(req.params.id, parseWith(changeSchema, req.body));
    log(req.user?.username, `« ${changed.id} » modifié (${changed.state})`);
    res.json(changed);
  });

  router.delete('/:id', async (req, res) => {
    await modules.uninstall(req.params.id);
    log(req.user?.username, `« ${req.params.id} » désinstallé`);
    res.status(204).end();
  });

  router.get('/:id/log', (req, res) => {
    res.json(modules.listLog(req.params.id));
  });

  router.use(refuseUnreadableForm);
  router.use((error: unknown, _req: unknown, _res: unknown, next: (error: unknown) => void) => {
    const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
    next(tooLarge ? new HttpError(413, msg('upload.tooLarge', { max: MAX_MODULE_ZIP_BYTES / (1024 * 1024) })) : error);
  });

  return router;
}
