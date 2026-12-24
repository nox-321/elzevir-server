import { Router, type NextFunction, type Request, type Response } from 'express';
import { ingestEpub } from '../epub/ingest.js';
import type { EpubContext } from '../epub/types.js';
import { removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { AlreadyInLibraryError } from '../repos/books.js';
import type { ProgressRepo } from '../repos/progress.js';
import { createEpubUpload } from './books.js';
import { countUpload, createDeviceRouter, currentUserId, refuseBrowser, type DeviceRouterDeps } from './device.js';

const UNREADABLE_FORM = /^(Unexpected end of (form|file)|Malformed part header|Multipart: Boundary not found|Request (aborted|closed))$/;

export interface DeviceBooksRouterDeps extends DeviceRouterDeps {
  epub: EpubContext;
  progress: ProgressRepo;
}

/** Livres envoyés par la liseuse, un par requête, sous `/device/books`. Même import que le web. */
export function createDeviceBooksRouter({ epub, progress, ...deps }: DeviceBooksRouterDeps): Router {
  return createDeviceRouter(deps, 'deviceBooks.httpsRequired', (router) => {
    router.post(
      '/',
      refuseBrowser,
      countUpload(deps.uploadLimiter, 'deviceBooks.tooMany'),
      createEpubUpload(epub.tmpDir),
      async (req, res) => {
        const file = req.file;
        if (!file) throw new HttpError(400, 'upload.missing');
        let owner: number;
        try {
          owner = currentUserId(req, deps.users);
        } catch (error) {
          await removeQuiet(file.path);
          throw error;
        }
        try {
          const upload = { ownerId: owner, uploadPath: file.path, originalName: file.originalname, fromDevice: true, force: req.body?.force === '1' };
          const added = await ingestEpub(epub, upload);
          if (added.restored) {
            res.json({ status: 'restored' });
            return;
          }
          progress.alignStatuses(owner, [added.id]);
          res.status(201).json({ status: 'added' });
        } catch (error) {
          if (!(error instanceof AlreadyInLibraryError)) throw error;
          res.json({ status: 'present' });
        }
      },
    );

    // Formulaire tronqué ou envoi interrompu : multer transmet l'erreur brute, sans code, qui deviendrait une erreur 500.
    router.use((error: unknown, _req: Request, _res: Response, next: NextFunction) => {
      const unreadable = error instanceof Error && UNREADABLE_FORM.test(error.message);
      next(unreadable ? new HttpError(400, 'request.unreadable') : error);
    });
  });
}
