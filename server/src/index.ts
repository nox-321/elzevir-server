import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { AttemptLimiter } from './auth/bruteforce.js';
import { SessionService } from './auth/session.js';
import { createApp } from './app.js';
import { bootstrapAdmin } from './bootstrap.js';
import { undoInterruptedWrites } from './cbz/edit.js';
import { ConfigError, ensureDataDirs, loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { backfillPartialHashes } from './epub/partial-hash-backfill.js';
import { RECEPTION_LIMITS } from './lib/reception.js';
import { AnnotationsRepo } from './repos/annotations.js';
import { BackupsRepo } from './repos/backups.js';
import { BooksRepo } from './repos/books.js';
import { InventoriesRepo } from './repos/inventories.js';
import { ProgressRepo } from './repos/progress.js';
import { ShelvesRepo } from './repos/shelves.js';
import { StatisticsRepo } from './repos/statistics.js';
import { UsersRepo } from './repos/users.js';
import { startTrashPurgeScheduler } from './trash.js';

/** Supprime les fichiers temporaires laissés par un arrêt brutal. */
async function cleanTmp(tmpDir: string): Promise<void> {
  for (const name of await readdir(tmpDir)) await rm(path.join(tmpDir, name), { recursive: true, force: true });
}

async function main(): Promise<void> {
  const config = loadConfig(process.env, path.resolve(import.meta.dirname, '../../web/dist'));
  ensureDataDirs(config);
  await cleanTmp(config.tmpDir);

  const db = openDatabase(config.databasePath);
  const users = new UsersRepo(db);
  if (await bootstrapAdmin(users, config)) process.stdout.write(`Compte administrateur « ${config.adminUser} » créé.\n`);

  const books = new BooksRepo(db);
  const shelves = new ShelvesRepo(db);
  const undone = await undoInterruptedWrites(books, config.booksDir);
  if (undone.restored > 0) process.stdout.write(`[livres] Écriture interrompue annulée pour ${undone.restored} CBZ : corrections à refaire.\n`);
  const backfill = await backfillPartialHashes({ books, booksDir: config.booksDir });
  if (backfill.updated > 0) process.stdout.write(`[kosync] Hash partiel calculé pour ${backfill.updated} livre(s).\n`);

  const progress = new ProgressRepo(db);
  const app = createApp({
    config,
    users,
    books,
    shelves,
    sessions: new SessionService(db, SessionService.loadSecret(config.dataDir), config.sessionTtlDays),
    limiter: new AttemptLimiter(),
    progress,
    backups: new BackupsRepo(db),
    inventories: new InventoriesRepo(db),
    annotations: new AnnotationsRepo(db),
    statistics: new StatisticsRepo(db, progress),
    kosyncLimiter: new AttemptLimiter(),
  });

  // Après `createApp`, qui applique le mode de bibliothèque : la purge en dépend.
  const purgeTimer = startTrashPurgeScheduler(
    { books, booksDir: config.booksDir, coversDir: config.coversDir },
    config.trashRetentionDays,
  );

  const server = app.listen(config.port, () => {
    process.stdout.write(`Elzevir écoute sur le port ${config.port} (données : ${config.dataDir}).\n`);
  });

  // Plafond commun, qui doit laisser passer les envois de livres ; `limitReception` garde 5 minutes aux autres requêtes.
  server.requestTimeout = RECEPTION_LIMITS.uploadMs + RECEPTION_LIMITS.requestMs;

  const shutdown = (): void => {
    clearInterval(purgeTimer);
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) process.stderr.write(`Configuration invalide : ${error.message}\n`);
  else console.error(error);
  process.exit(1);
});
