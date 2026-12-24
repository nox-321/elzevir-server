import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { HttpError } from '../lib/errors.js';
import type { ModuleManager } from '../modules/manager.js';
import { findPanelFile } from '../modules/panel.js';

const MAX_BODY_BYTES = 64 * 1024;

/** Le panneau est affiché dans un cadre de l'application. Ce n'est pas une barrière contre le module, déjà exécuté par le serveur. */
const PANEL_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

type ModuleParams = { id: string };

/** Partie de l'adresse demandée qui suit « ? », comprise. */
function searchOf(req: Request<ModuleParams>): string {
  const start = req.originalUrl.indexOf('?');
  return start === -1 ? '' : req.originalUrl.slice(start);
}

function firstValues(search: string): Record<string, string> {
  const values = Object.create(null) as Record<string, string>;
  for (const [key, value] of new URLSearchParams(search)) values[key] ??= value;
  return values;
}

const receiveBody = express.raw({ type: () => true, limit: MAX_BODY_BYTES });

/** Corps JSON d'un POST ; `null` s'il est vide. */
async function readBody(req: Request<ModuleParams>, res: Response): Promise<unknown> {
  await new Promise<void>((resolve, reject) => {
    receiveBody(req as unknown as Request, res, (error?: unknown) => {
      if (!error) return resolve();
      const { type, status } = error as { type?: string; status?: number };
      // « Trop volumineux » a déjà son texte ; les autres refus viennent d'un encodage inconnu ou abîmé.
      reject(type !== 'entity.too.large' && status !== undefined && status < 500 ? new HttpError(status, 'request.unreadable') : error);
    });
  });
  const body: unknown = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0) return null;
  if (!req.is('application/json')) throw new HttpError(415, 'request.jsonExpected');
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'request.invalidJson');
  }
}

/**
 * Routes déclarées par un module (`runtime`) et fichiers de son panneau (`panel`). À monter sur `/api/modules/:id`, avant
 * la lecture des corps JSON : la limite est ici plus basse, et `guards` (session, puis administrateur) passe d'abord.
 */
export function createModuleRuntimeRouter({ modules, guards }: { modules: ModuleManager; guards: RequestHandler[] }): Router {
  const router = Router({ mergeParams: true });

  function noStore(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }

  // Avant `guards` : un refus s'affiche aussi dans le cadre.
  function panelHeaders(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', PANEL_POLICY);
    next();
  }

  router.use('/runtime', noStore, ...guards, async (req: Request<ModuleParams>, res: Response) => {
    const instance = modules.runtime(req.params.id);
    const found = instance.match(req.method, req.path);
    if ('allowed' in found) {
      if (found.allowed.length === 0) throw new HttpError(404, 'request.routeNotFound');
      res.setHeader('Allow', found.allowed.join(', '));
      throw new HttpError(405, 'request.methodNotAllowed');
    }
    const { user } = req;
    if (!user) throw new HttpError(401, 'auth.required');
    const json = await instance.handle(found.handler, {
      method: found.method,
      path: req.path,
      params: found.params,
      query: firstValues(searchOf(req)),
      body: found.method === 'POST' ? await readBody(req, res) : null,
      user: { id: user.id, username: user.username, role: user.role },
    });
    if (json === undefined) res.status(204).end();
    else res.type('application/json').end(json);
  });

  router.use('/panel', noStore, panelHeaders, ...guards, async (req: Request<ModuleParams>, res: Response, next: NextFunction) => {
    const { codeDir, folder, page } = modules.panel(req.params.id);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      throw new HttpError(405, 'request.methodNotAllowed');
    }
    // Sans la barre finale, les adresses relatives du panneau se résoudraient un dossier trop haut.
    const search = searchOf(req);
    if (req.path === '/' && !req.originalUrl.slice(0, req.originalUrl.length - search.length).endsWith('/')) {
      res.redirect(308, `${req.baseUrl}/${search}`);
      return;
    }
    const found = await findPanelFile(codeDir, folder, req.path === '/' ? encodeURIComponent(page) : req.path.slice(1));
    if (!found) throw new HttpError(404, 'request.routeNotFound');
    // Les fichiers sont déjà choisis et vérifiés ; `root` évite qu'un dossier de données caché (« .elzevir ») ne soit refusé.
    const options = { root: found.root, dotfiles: 'allow', cacheControl: false, etag: false, lastModified: false, acceptRanges: false } as const;
    res.sendFile(found.file, options, (error) => {
      if (error && !res.headersSent) next(error);
    });
  });

  return router;
}
