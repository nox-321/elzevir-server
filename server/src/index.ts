import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { AttemptLimiter } from './auth/bruteforce.js';
import { SessionService } from './auth/session.js';
import { bookFiles, createApp, createBulkEditor, createMarking, createModules } from './app.js';
import { bootstrapAdmin } from './bootstrap.js';
import { undoInterruptedWrites } from './cbz/edit.js';
import { ConfigError, ensureDataDirs, loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { backfillPartialHashes } from './epub/partial-hash-backfill.js';
import { backfillTags } from './epub/read-tags.js';
import { settleInterruptedEpubWrites } from './epub/replace.js';
import { RECEPTION_LIMITS } from './lib/reception.js';
import { SERVER_VERSION } from './lib/version.js';
import { AnnotationsRepo } from './repos/annotations.js';
import { HighlightsRepo } from './repos/highlights.js';
import { ProposalsRepo } from './repos/proposals.js';
import { BackupsRepo } from './repos/backups.js';
import { BooksRepo } from './repos/books.js';
import { BulkEditsRepo } from './repos/bulk-edits.js';
import { DeviceAccessRepo } from './repos/device-access.js';
import { DeviceLibraryRepo } from './repos/device-library.js';
import { DevicesRepo } from './repos/devices.js';
import { DuplicatesRepo } from './repos/duplicates.js';
import { FontsRepo } from './repos/fonts.js';
import { InventoriesRepo } from './repos/inventories.js';
import { MarkingRepo } from './repos/marking.js';
import { ModulesRepo } from './repos/modules.js';
import { ProgressRepo } from './repos/progress.js';
import { ProviderTokensRepo } from './repos/provider-tokens.js';
import { ReviewsRepo } from './repos/reviews.js';
import { SeriesGapsRepo } from './repos/series-gaps.js';
import { ShelvesRepo } from './repos/shelves.js';
import { StatisticsRepo } from './repos/statistics.js';
import { UsersRepo } from './repos/users.js';
import { ServerBackups } from './server-backup/service.js';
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
  const settled = await settleInterruptedEpubWrites(bookFiles(config, books));
  if (settled.finished > 0) process.stdout.write(`[livres] Écriture interrompue terminée pour ${settled.finished} EPUB.\n`);
  const undone = await undoInterruptedWrites(books, config.booksDir);
  if (undone.restored > 0) process.stdout.write(`[livres] Écriture interrompue annulée pour ${undone.restored} CBZ : corrections à refaire.\n`);
  const backfill = await backfillPartialHashes({ books, booksDir: config.booksDir });
  if (backfill.updated > 0) process.stdout.write(`[kosync] Hash partiel calculé pour ${backfill.updated} livre(s).\n`);

  const progress = new ProgressRepo(db);
  const modules = createModules({ config, users, books, progress }, new ModulesRepo(db));
  const secret = SessionService.loadSecret(config.dataDir);
  const serverBackups = new ServerBackups({ config, db });
  const marking = createMarking({ config, books, serverBackups }, new MarkingRepo(db));
  const bulkEditor = createBulkEditor({ config, books, serverBackups }, new BulkEditsRepo(db));
  const app = createApp({
    marking,
    bulkEditor,
    config,
    serverBackups,
    users,
    deviceAccess: new DeviceAccessRepo(db, secret),
    devices: new DevicesRepo(db),
    deviceLibrary: new DeviceLibraryRepo(db),
    duplicates: new DuplicatesRepo(db, books),
    gaps: new SeriesGapsRepo(db),
    reviews: new ReviewsRepo(db),
    books,
    shelves,
    sessions: new SessionService(db, secret, config.sessionTtlDays),
    limiter: new AttemptLimiter(),
    progress,
    backups: new BackupsRepo(db),
    fonts: new FontsRepo(db),
    inventories: new InventoriesRepo(db),
    annotations: new AnnotationsRepo(db),
    highlights: new HighlightsRepo(db),
    proposals: new ProposalsRepo(db),
    statistics: new StatisticsRepo(db, progress),
    kosyncLimiter: new AttemptLimiter(),
    modules,
    providerTokens: new ProviderTokensRepo(db),
  });

  // Après `createApp`, qui applique le mode de bibliothèque : la purge en dépend.
  const purgeTimer = startTrashPurgeScheduler(
    { books, booksDir: config.booksDir, coversDir: config.coversDir },
    config.trashRetentionDays,
  );

  const stopped = new AbortController();
  let tagsRead: Promise<void> = Promise.resolve();
  const server = app.listen(config.port, () => {
    process.stdout.write(`Elzevir ${SERVER_VERSION} écoute sur le port ${config.port} (données : ${config.dataDir}).\n`);
    serverBackups.start();
    tagsRead = backfillTags({ books, booksDir: config.booksDir }, stopped.signal)
      .then(({ read }) => {
        if (read > 0) process.stdout.write(`[livres] Étiquettes lues dans ${read} livre(s).\n`);
      })
      .catch((error: unknown) => console.error('[livres] Lecture des étiquettes :', error));
    // Une fois la bibliothèque accessible : un module lent ou en échec ne la retarde pas.
    modules.startAll().catch((error: unknown) => console.error('[modules] Démarrage impossible :', error));
  });

  // Plafond commun, qui doit laisser passer les envois de livres ; `limitReception` garde 5 minutes aux autres requêtes.
  server.requestTimeout = RECEPTION_LIMITS.uploadMs + RECEPTION_LIMITS.requestMs;

  if (modules.enabled) {
    // Erreur que personne n'a traitée. Le serveur s'arrête, comme sans ce gestionnaire, après avoir désactivé le module fautif.
    process.on('uncaughtException', (error) => {
      console.error(error);
      try {
        modules.blame(error);
      } finally {
        process.exit(1);
      }
    });
  }

  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    clearInterval(purgeTimer);
    const modulesStopped = modules.shutdown().catch((error: unknown) => console.error('[modules] Arrêt :', error));
    const backupsStopped = serverBackups.stop();
    stopped.abort();
    const booksStopped = Promise.all([marking.shutdown(), bulkEditor.shutdown(), tagsRead]);
    server.close(() => {
      void Promise.all([modulesStopped, backupsStopped, booksStopped]).then(() => {
        db.close();
        process.exit(0);
      });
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
