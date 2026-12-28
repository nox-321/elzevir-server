import { Router } from 'express';
import type { LibraryMarking } from '../library/marking.js';
import { userId } from './books.js';

/** « Marquer la bibliothèque », à monter derrière `requireAdmin`. */
export function createLibraryMarkingRouter({ marking }: { marking: LibraryMarking }): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (req, res) => {
    res.json(marking.overview(userId(req)));
  });

  router.post('/start', (req, res) => {
    marking.start();
    process.stdout.write(`[marquage] Lancé par « ${req.user?.username} ».\n`);
    res.status(202).json(marking.overview(userId(req)));
  });

  router.post('/stop', async (req, res) => {
    await marking.stop();
    res.json(marking.overview(userId(req)));
  });

  return router;
}
