import { createHash, randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import path from 'node:path';
import { Router, type ErrorRequestHandler } from 'express';
import multer from 'multer';
import { fontFileName, fontPath } from '../fonts/files.js';
import { readFont } from '../fonts/sfnt.js';
import { msg } from '../i18n/text.js';
import { atomicWriteFile, removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { FONT_LIMITS, type FontRecord, type FontsRepo } from '../repos/fonts.js';
import type { UsersRepo } from '../repos/users.js';
import { refuseUnreadableForm } from './books.js';
import { createDeviceRouter, currentUserId, type DeviceRouterDeps } from './device.js';

export interface FontsRouterDeps {
  fonts: FontsRepo;
  users: UsersRepo;
  fontsDir: string;
  tmpDir: string;
}

const refuseTooLarge: ErrorRequestHandler = (error: unknown, _req, _res, next) => {
  const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
  next(tooLarge ? new HttpError(413, msg('upload.tooLarge', { max: FONT_LIMITS.fileBytes / 1024 / 1024 })) : error);
};

function toPublicFont({ id, family, style, size }: FontRecord): Record<string, unknown> {
  return { id, family, style, size };
}

function parseId(raw: unknown): number {
  return typeof raw === 'string' && /^[1-9]\d{0,14}$/.test(raw) ? Number(raw) : 0;
}

/** Polices du compte connecté, à installer sur ses liseuses. */
export function createFontsRouter({ fonts, users, fontsDir, tmpDir }: FontsRouterDeps): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: FONT_LIMITS.fileBytes, files: 1, fields: 5, fieldSize: 1024 },
    defParamCharset: 'utf8',
  }).single('file');

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (req, res) => {
    res.json(fonts.list(currentUserId(req, users)).map(toPublicFont));
  });

  router.post('/', upload, async (req, res) => {
    const { file } = req;
    if (!file) throw new HttpError(400, 'upload.missing');
    const info = readFont(file.buffer);
    if (!info) throw new HttpError(415, 'fonts.invalid');
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const staged = path.join(tmpDir, randomUUID());
    try {
      await atomicWriteFile(staged, file.buffer);
      const added = fonts.add(
        currentUserId(req, users),
        { ...info, name: fontFileName(file.originalname), size: file.size, sha256 },
        (font) => renameSync(staged, fontPath(fontsDir, font)),
      );
      res.status(added.created ? 201 : 200).json({ ...toPublicFont(added.font), already_present: !added.created });
    } finally {
      await removeQuiet(staged);
    }
  });

  router.delete('/:id', async (req, res) => {
    const deleted = fonts.delete(currentUserId(req, users), parseId(req.params['id']));
    if (!deleted) throw new HttpError(404, 'fonts.notFound');
    await removeQuiet(fontPath(fontsDir, deleted));
    res.status(204).end();
  });

  router.use(refuseUnreadableForm, refuseTooLarge);

  return router;
}

export type DeviceFontsRouterDeps = Omit<DeviceRouterDeps, 'uploadLimiter'> & Pick<FontsRouterDeps, 'fonts' | 'fontsDir'>;

/** Les mêmes, lues par le module KOReader, sous `/device/fonts`. */
export function createDeviceFontsRouter({ fonts, fontsDir, ...deps }: DeviceFontsRouterDeps): Router {
  return createDeviceRouter(deps, 'fonts.httpsRequired', (router) => {
    router.get('/', (req, res) => {
      const list = fonts.list(currentUserId(req, deps.users));
      res.json({ format: 1, fonts: list.map(({ id, name, format, family, style, size, sha256 }) => ({ id, name: `${name}.${format}`, family, style, size, sha256 })) });
    });

    router.get('/:id', (req, res, next) => {
      const font = fonts.find(currentUserId(req, deps.users), parseId(req.params['id']));
      if (!font) throw new HttpError(404, 'fonts.notFound');
      res.type('application/octet-stream');
      res.sendFile(fontPath(fontsDir, font), { cacheControl: false, acceptRanges: false, dotfiles: 'allow' }, (error) => {
        if (error && !res.headersSent) next(new HttpError(404, 'fonts.notFound'));
      });
    });
  });
}
