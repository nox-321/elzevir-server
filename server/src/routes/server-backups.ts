import { Router } from 'express';
import { z } from 'zod';
import type { AttemptLimiter } from '../auth/bruteforce.js';
import { confirmPassword } from '../auth/confirm.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { UsersRepo } from '../repos/users.js';
import { SCHEDULES, type ServerBackups } from '../server-backup/service.js';
import { userId } from './books.js';

const settingsSchema = z.strictObject({ schedule: z.enum(SCHEDULES), keep: z.number().int().min(1).max(30), books: z.boolean() });

const ticketSchema = z.strictObject({
  password: z.string().min(1).max(1000),
  /** Nouvelle sauvegarde, avec ou sans les livres… */
  books: z.boolean().optional(),
  /** … ou copie automatique existante. */
  name: z.string().max(100).optional(),
});

/** Silence au-delà duquel un téléchargement est abandonné : il empêche toute autre sauvegarde. */
const IDLE_MS = 5 * 60 * 1000;

export interface ServerBackupsRouterDeps {
  serverBackups: ServerBackups;
  users: UsersRepo;
  limiter: AttemptLimiter;
}

/**
 * Sauvegarde du serveur entier, à monter derrière `requireAdmin`. L'archive contient les empreintes des mots de passe et
 * les secrets des modules : la télécharger redemande le mot de passe. Il s'échange contre un ticket, à usage unique et lié
 * au compte, parce que le navigateur ne peut enregistrer un gros fichier au fil de l'eau qu'à partir d'une adresse.
 */
export function createServerBackupsRouter({ serverBackups, users, limiter }: ServerBackupsRouterDeps): Router {
  const router = Router();
  const log = (actor: string | undefined, message: string): void => {
    process.stdout.write(`[sauvegarde] ${message} par « ${actor} ».\n`);
  };

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', async (_req, res) => {
    res.json(await serverBackups.overview());
  });

  router.put('/settings', async (req, res) => {
    const settings = parseWith(settingsSchema, req.body);
    serverBackups.configure(settings);
    log(req.user?.username, `Copie automatique réglée (${settings.schedule})`);
    res.json(settings);
  });

  router.post('/tickets', async (req, res) => {
    const { password, books = true, name } = parseWith(ticketSchema, req.body);
    const admin = await confirmPassword({ users, limiter }, req, password);
    // Le rôle a pu être retiré pendant la vérification.
    if (admin.role !== 'admin') throw new HttpError(403, 'auth.adminOnly');
    const ticket = await serverBackups.issueTicket(admin.id, name === undefined ? { kind: 'new', books } : { kind: 'copy', name });
    res.status(201).json({ url: `/api/server-backups/tickets/${ticket}` });
  });

  router.get('/tickets/:ticket', async (req, res) => {
    if (req.method !== 'GET') throw new HttpError(404, 'request.routeNotFound');
    const download = serverBackups.redeemTicket(userId(req), req.params.ticket);
    res.setTimeout(IDLE_MS, () => res.destroy());
    if (download.kind === 'copy') {
      const file = await serverBackups.findCopy(download.name);
      log(req.user?.username, `Copie « ${download.name} » téléchargée`);
      await new Promise<void>((resolve, reject) => {
        res.download(file, download.name, { dotfiles: 'allow', cacheControl: false, acceptRanges: false }, (error) => {
          if (error && !res.headersSent) reject(error);
          else resolve();
        });
      });
      return;
    }
    try {
      await serverBackups.write(download.books, res, () => {
        res.type('application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${serverBackups.fileName(download.books)}"`);
      });
      log(req.user?.username, `Sauvegarde ${download.books ? 'complète' : 'sans les livres'} téléchargée`);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        res.removeHeader('Content-Disposition');
        throw error;
      }
      // La connexion est coupée : le navigateur signale un téléchargement en échec, et l'archive n'a pas de sommaire.
      res.destroy();
      const closed = (error as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE';
      console.error('[sauvegarde] Téléchargement interrompu :', closed ? 'connexion fermée' : error);
    }
  });

  router.delete('/copies/:name', async (req, res) => {
    await serverBackups.removeCopy(req.params.name);
    log(req.user?.username, `Copie « ${req.params.name} » supprimée`);
    res.status(204).end();
  });

  return router;
}
