import path from 'node:path';
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import multer from 'multer';
import { AttemptLimiter } from './auth/bruteforce.js';
import { requireAdmin, type SessionService } from './auth/session.js';
import type { Config } from './config.js';
import { EnrichService } from './enrich/service.js';
import { depositBook } from './epub/deposit.js';
import type { EpubContext } from './epub/types.js';
import { maxMegabytes } from './formats.js';
import { errorLanguage } from './i18n/request.js';
import { msg } from './i18n/text.js';
import { HttpError } from './lib/errors.js';
import { isSecureRequest } from './lib/https.js';
import { refuseForeignWrites } from './lib/origin.js';
import { BulkEditor, type BulkEditorDeps } from './library/bulk-edit.js';
import { LibraryMarking, type LibraryMarkingDeps } from './library/marking.js';
import { RECEPTION_LIMITS, limitReception, type ReceptionLimits } from './lib/reception.js';
import { ModuleManager, type ModuleTimings } from './modules/manager.js';
import { clearOpdsRequests, listOpdsRequests } from './opds/request-log.js';
import { createReaderPage } from './reader-page.js';
import type { AnnotationsRepo } from './repos/annotations.js';
import type { HighlightsRepo } from './repos/highlights.js';
import type { BackupsRepo } from './repos/backups.js';
import type { BooksRepo } from './repos/books.js';
import type { DeviceAccessRepo } from './repos/device-access.js';
import type { DeviceLibraryRepo } from './repos/device-library.js';
import type { DevicesRepo } from './repos/devices.js';
import type { DuplicatesRepo } from './repos/duplicates.js';
import type { FontsRepo } from './repos/fonts.js';
import type { InventoriesRepo } from './repos/inventories.js';
import type { BulkEditsRepo } from './repos/bulk-edits.js';
import type { MarkingRepo } from './repos/marking.js';
import type { ModulesRepo } from './repos/modules.js';
import type { ProgressRepo } from './repos/progress.js';
import type { ProviderTokensRepo } from './repos/provider-tokens.js';
import type { ReviewsRepo } from './repos/reviews.js';
import type { SeriesGapsRepo } from './repos/series-gaps.js';
import type { ShelvesRepo } from './repos/shelves.js';
import type { ProposalsRepo } from './repos/proposals.js';
import type { StatisticsRepo } from './repos/statistics.js';
import type { UsersRepo } from './repos/users.js';
import type { ServerBackups } from './server-backup/service.js';
import { createAuthRouter } from './routes/auth.js';
import { createBackupsRouter, createWebBackupsRouter } from './routes/backups.js';
import { createBulkEditRouter } from './routes/bulk-edit.js';
import { createBooksRouter } from './routes/books.js';
import { createDeviceBooksRouter } from './routes/device-books.js';
import { createDeviceLibraryRouter } from './routes/device-library.js';
import { createDevicePositionsRouter } from './routes/device-positions.js';
import { createDeviceInfoRouter } from './routes/device.js';
import { createDevicesRouter } from './routes/devices.js';
import { createDuplicatesRouter } from './routes/duplicates.js';
import { createEnrichRouter } from './routes/enrich.js';
import { createDeviceFontsRouter, createFontsRouter } from './routes/fonts.js';
import { createInventoriesRouter, createInventoryRouter } from './routes/inventories.js';
import { createKosyncRouter } from './routes/kosync.js';
import { createLibraryMarkingRouter } from './routes/library-marking.js';
import { createDeviceMetadataRouter, createProposalsRouter } from './routes/metadata.js';
import { createModuleRuntimeRouter } from './routes/module-runtime.js';
import { createModulesRouter } from './routes/modules.js';
import { createOpdsRouter } from './routes/opds.js';
import {
  createDeviceTokensRouter,
  createPairingConfirmRouter,
  createPairingLimiters,
  createPairingRouter,
  type PairingLimiters,
} from './routes/pairing.js';
import { createProviderTokensRouter } from './routes/provider-tokens.js';
import { createProviderRouter } from './routes/provider.js';
import { createReadingRouter } from './routes/reading.js';
import {
  createAnnotationsRouter,
  createDeviceAnnotationsRouter,
  createDeviceStatisticsRouter,
  createStatisticsRouter,
} from './routes/reading-journal.js';
import { createDeviceMarksRouter, createDeviceShelvesRouter } from './routes/device-marks.js';
import { createDeviceHighlightsRouter, createHighlightsRouter } from './routes/highlights.js';
import { createReceiptsRouter } from './routes/receipts.js';
import { createDeviceReviewsRouter } from './routes/reviews.js';
import { createSeriesRouter } from './routes/series.js';
import { createServerBackupsRouter } from './routes/server-backups.js';
import { createShelvesRouter } from './routes/shelves.js';
import { createTrashRouter } from './routes/trash.js';
import { createUsersRouter } from './routes/users.js';

export interface AppDeps {
  /** « Marquer la bibliothèque », voir `createMarking`. */
  marking: LibraryMarking;
  config: Config;
  users: UsersRepo;
  /** Liseuses associées par code. */
  deviceAccess: DeviceAccessRepo;
  devices: DevicesRepo;
  deviceLibrary: DeviceLibraryRepo;
  books: BooksRepo;
  /** Correction de plusieurs livres, voir `createBulkEditor`. */
  bulkEditor: BulkEditor;
  duplicates: DuplicatesRepo;
  gaps: SeriesGapsRepo;
  reviews: ReviewsRepo;
  shelves: ShelvesRepo;
  sessions: SessionService;
  limiter: AttemptLimiter;
  progress: ProgressRepo;
  backups: BackupsRepo;
  /** Sauvegardes du serveur entier. */
  serverBackups: ServerBackups;
  fonts: FontsRepo;
  inventories: InventoriesRepo;
  proposals: ProposalsRepo;
  annotations: AnnotationsRepo;
  highlights: HighlightsRepo;
  statistics: StatisticsRepo;
  /** Modules installés, voir `createModules`. */
  modules: ModuleManager;
  providerTokens: ProviderTokensRepo;
  /** Anti-bruteforce propre à kosync, distinct de `limiter` (web et OPDS). */
  kosyncLimiter: AttemptLimiter;
  /** Enrichissement des fiches ; à défaut, service construit depuis `config`, avec le `fetch` de Node. */
  enrich?: EnrichService;
  /** Limite, par utilisateur, des demandes qui sortent vers Open Library et Google Books. */
  enrichLimiter?: AttemptLimiter;
  /** Limite, par utilisateur, des envois de sauvegardes de la liseuse. */
  backupLimiter?: AttemptLimiter;
  /** Limite, par utilisateur, des envois d'inventaires de la liseuse. */
  inventoryLimiter?: AttemptLimiter;
  /** Limite, par utilisateur, des livres envoyés par la liseuse. */
  deviceBooksLimiter?: AttemptLimiter;
  /** Limite, par utilisateur, des pages de la bibliothèque demandées par la liseuse. */
  deviceLibraryLimiter?: AttemptLimiter;
  /** Limite, par utilisateur, des échanges de positions avec le module. */
  devicePositionsLimiter?: AttemptLimiter;
  deviceHighlightsLimiter?: AttemptLimiter;
  deviceShelvesLimiter?: AttemptLimiter;
  deviceMarksLimiter?: AttemptLimiter;
  /** Limite, par utilisateur, des accusés de réception de la liseuse. */
  receiptLimiter?: AttemptLimiter;
  /** Limite, par utilisateur, des envois de surlignages, de statistiques, de corrections et d'avis de la liseuse, comptés à part. */
  journalLimiters?: { annotations: AttemptLimiter; statistics: AttemptLimiter; metadata?: AttemptLimiter; reviews?: AttemptLimiter };
  /** Échecs d'authentification des fournisseurs, par adresse, et livres qu'ils envoient, par utilisateur. */
  providerLimiters?: { failures: AttemptLimiter; uploads: AttemptLimiter };
  /** Association des liseuses ; à défaut, `createPairingLimiters`. */
  pairingLimiters?: PairingLimiters;
  /** Durées de réception des requêtes ; à défaut, `RECEPTION_LIMITS`. */
  reception?: ReceptionLimits;
}

/** Recherches et couvertures (aperçu, enregistrement) par quart d'heure et par utilisateur. */
const MAX_ENRICH_CALLS = 60;

/** Envois de sauvegardes par quart d'heure et par utilisateur. */
const MAX_BACKUP_UPLOADS = 30;

/** Envois d'inventaires par quart d'heure et par utilisateur : un par synchronisation. */
const MAX_INVENTORY_UPLOADS = 60;

/** Livres envoyés par la liseuse par quart d'heure et par utilisateur. */
const MAX_DEVICE_BOOKS = 300;

/** Livres envoyés avec un jeton par quart d'heure et par utilisateur, refus compris. */
const MAX_PROVIDER_BOOKS = 300;

/** Pages de la bibliothèque et demandes de livres, par quart d'heure et par utilisateur ; les couvertures ne comptent pas. */
const MAX_LIBRARY_REQUESTS = 600;

/** Requêtes par quart d'heure et par utilisateur, pour chacune des autres routes de la 1.6.1. */
const MAX_DEVICE_REQUESTS = 120;

/** Accusés de réception par quart d'heure et par utilisateur : un par synchronisation, deux si le précédent s'est perdu. */
const MAX_RECEIPTS = 60;

/** Envois de surlignages, et autant de statistiques, par quart d'heure et par utilisateur : 20 au plus par synchronisation. */
const MAX_JOURNAL_UPLOADS = 120;

const CONTENT_SECURITY_POLICY =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

/** Six mois. Sans `includeSubDomains` : les autres sous-domaines ne dépendent pas d'Elzevir. */
const STRICT_TRANSPORT_SECURITY = 'max-age=15552000';

function securityHeaders(trustProxy: number): RequestHandler {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    if (isSecureRequest(req, trustProxy)) res.setHeader('Strict-Transport-Security', STRICT_TRANSPORT_SECURITY);
    next();
  };
}

/** Ramène toute erreur à une `HttpError` ; une erreur imprévue est journalisée. */
function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof multer.MulterError) {
    return error.code === 'LIMIT_FILE_SIZE'
      ? new HttpError(413, msg('upload.tooLarge', { max: maxMegabytes((error as { filename?: string }).filename ?? '') }))
      : new HttpError(400, 'upload.invalid');
  }
  const { type } = error as { type?: string };
  if (type === 'entity.parse.failed') return new HttpError(400, 'request.invalidJson');
  if (type === 'entity.too.large') return new HttpError(413, 'request.bodyTooLarge');
  console.error(error);
  return new HttpError(500, 'request.internalError');
}

export function bookFiles(config: Pick<Config, 'tmpDir' | 'booksDir' | 'coversDir'>, books: BooksRepo): EpubContext {
  return { tmpDir: config.tmpDir, booksDir: config.booksDir, coversDir: config.coversDir, books };
}

/** Marquage de la bibliothèque, en pause pendant les sauvegardes du serveur. Ne démarre rien. */
export function createMarking(
  { config, books, serverBackups }: Pick<AppDeps, 'config' | 'books' | 'serverBackups'>,
  repo: MarkingRepo,
  options: Pick<LibraryMarkingDeps, 'freeBytes' | 'waitMs'> = {},
): LibraryMarking {
  return new LibraryMarking({ epub: bookFiles(config, books), repo, isBackupRunning: () => serverBackups.running, ...options });
}

/** Correction de plusieurs livres, en pause pendant les sauvegardes du serveur. Ne démarre rien. */
export function createBulkEditor(
  { config, books, serverBackups }: Pick<AppDeps, 'config' | 'books' | 'serverBackups'>,
  repo: BulkEditsRepo,
  options: Pick<BulkEditorDeps, 'freeBytes' | 'waitMs'> = {},
): BulkEditor {
  return new BulkEditor({ epub: bookFiles(config, books), repo, isBackupRunning: () => serverBackups.running, ...options });
}

/** Gestionnaire de modules, dont les dépôts suivent le même import que `POST /provider/v1/books`. Ne démarre rien. */
export function createModules(
  { config, users, books, progress }: Pick<AppDeps, 'config' | 'users' | 'books' | 'progress'>,
  repo: ModulesRepo,
  timings?: Partial<ModuleTimings>,
): ModuleManager {
  const deposit = { epub: bookFiles(config, books), progress };
  return new ModuleManager({ config, repo, users, deposit: (book) => depositBook(deposit, book), ...(timings ? { timings } : {}) });
}

/** Construit l'application et applique à la base le mode de bibliothèque de `config`. */
export function createApp(deps: AppDeps): Express {
  const { config, users, deviceAccess: access, books, shelves, progress, inventories, annotations, statistics, sessions, limiter, kosyncLimiter } = deps;
  const epub = bookFiles(config, books);
  books.setLibraryMode(config.libraryMode);
  const pairing = { access, limiters: deps.pairingLimiters ?? createPairingLimiters() };
  const purgeDeps = { books, booksDir: config.booksDir, coversDir: config.coversDir };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(limitReception(deps.reception ?? RECEPTION_LIMITS));
  app.use(securityHeaders(config.trustProxy));

  app.get('/api/health', (_req, res) => {
    res.json({ state: 'OK' });
  });

  app.use('/api', refuseForeignWrites(config.trustProxy));
  app.use('/api/modules/:id', createModuleRuntimeRouter({ modules: deps.modules, guards: [sessions.requireSession(), requireAdmin] }));
  app.use('/api', express.json({ limit: '100kb' }));
  app.use('/api/auth', createAuthRouter({ users, sessions, limiter, libraryMode: config.libraryMode }));
  app.use('/api', sessions.requireSession());
  app.use('/api/books', createBooksRouter({ books, shelves, progress, inventories, access, reviews: deps.reviews, epub }));
  app.use('/api/books', createReadingRouter({ books, progress, booksDir: config.booksDir }));
  app.use('/api/books', createHighlightsRouter({ books, annotations, highlights: deps.highlights }));
  app.use(
    '/api/books',
    createEnrichRouter({
      books,
      epub,
      enrich: deps.enrich ?? new EnrichService({ config, books }),
      limiter: deps.enrichLimiter ?? new AttemptLimiter(MAX_ENRICH_CALLS),
    }),
  );
  app.use('/api/series', createSeriesRouter({ books, gaps: deps.gaps }));
  app.use('/api/duplicates', createDuplicatesRouter({ duplicates: deps.duplicates, books, shelves, progress, annotations, statistics, booksDir: config.booksDir }));
  app.use('/api/bulk-edit', createBulkEditRouter({ editor: deps.bulkEditor }));
  // Comptes à qui l'on peut montrer un livre : leur nom, rien de plus. Aucun dans la bibliothèque commune, où il n'y a rien à partager.
  app.get('/api/share-accounts', (req, res) => {
    res.json(config.libraryMode === 'shared' ? [] : users.listNames().filter(({ id }) => id !== req.user?.id));
  });
  app.use('/api/shelves', createShelvesRouter({ shelves }));
  app.use('/api/trash', createTrashRouter({ books, purgeDeps, retentionDays: config.trashRetentionDays }));
  app.use('/api/provider-tokens', createProviderTokensRouter({ tokens: deps.providerTokens }));
  app.use('/api/device-pairings', createPairingConfirmRouter(pairing));
  app.use('/api/metadata-proposals', createProposalsRouter({ proposals: deps.proposals, books, epub }));
  app.use('/api/devices', createDevicesRouter({ devices: deps.devices }));
  app.use('/api/device-tokens', createDeviceTokensRouter({ access }));
  app.use('/api/modules', requireAdmin, createModulesRouter({ modules: deps.modules, users, limiter, tmpDir: config.tmpDir }));
  app.use('/api/server-backups', requireAdmin, createServerBackupsRouter({ serverBackups: deps.serverBackups, users, limiter }));
  app.use('/api/library-marking', requireAdmin, createLibraryMarkingRouter({ marking: deps.marking }));
  app.use('/api/backups', createWebBackupsRouter({ backups: deps.backups }));
  app.use('/api/fonts', createFontsRouter({ fonts: deps.fonts, users, fontsDir: config.fontsDir, tmpDir: config.tmpDir }));
  app.use('/api/inventories', createInventoriesRouter({ inventories }));
  app.use('/api/annotations', createAnnotationsRouter({ annotations, books, defaultLanguage: config.defaultLanguage }));
  app.use('/api/statistics', createStatisticsRouter({ statistics }));
  app.use(
    '/api/users',
    requireAdmin,
    createUsersRouter({ users, progress, fonts: deps.fonts, booksDir: config.booksDir, coversDir: config.coversDir, fontsDir: config.fontsDir }),
  );
  // Journal des requêtes OPDS, kosync, sauvegardes, inventaires, envois, polices, accusés de réception, surlignages et statistiques : sert à diagnostiquer un client (KOReader) à distance.
  app.get('/api/admin/opds-log', requireAdmin, (req, res) => {
    const raw = req.query['limit'];
    const limit = typeof raw === 'string' ? Number(raw) : 100;
    res.json({ entries: listOpdsRequests(limit) });
  });
  app.delete('/api/admin/opds-log', requireAdmin, (_req, res) => {
    clearOpdsRequests();
    res.status(204).end();
  });
  app.use('/api', (_req, _res) => {
    throw new HttpError(404, 'request.routeNotFound');
  });

  app.use('/opds', createOpdsRouter({ config, users, access, books, limiter }));
  app.use('/device/pair', createPairingRouter({ config, ...pairing }));
  app.use('/device/info', createDeviceInfoRouter({ config, users, access, limiter }));
  app.use(
    '/device/backups',
    createBackupsRouter({
      config,
      users,
      access,
      backups: deps.backups,
      limiter,
      uploadLimiter: deps.backupLimiter ?? new AttemptLimiter(MAX_BACKUP_UPLOADS),
    }),
  );
  app.use(
    '/device/inventory',
    createInventoryRouter({
      config,
      users,
      access,
      inventories,
      annotations,
      statistics,
      proposals: deps.proposals,
      limiter,
      uploadLimiter: deps.inventoryLimiter ?? new AttemptLimiter(MAX_INVENTORY_UPLOADS),
    }),
  );
  app.use(
    '/device/books',
    createDeviceBooksRouter({
      config,
      users,
      access,
      epub,
      progress,
      limiter,
      uploadLimiter: deps.deviceBooksLimiter ?? new AttemptLimiter(MAX_DEVICE_BOOKS),
    }),
  );
  app.use('/device/fonts', createDeviceFontsRouter({ config, users, access, fonts: deps.fonts, fontsDir: config.fontsDir, limiter }));
  app.use(
    '/device/library',
    createDeviceLibraryRouter({
      config,
      users,
      access,
      library: deps.deviceLibrary,
      books,
      shelves,
      coversDir: config.coversDir,
      limiter,
      uploadLimiter: deps.deviceLibraryLimiter ?? new AttemptLimiter(MAX_LIBRARY_REQUESTS),
    }),
  );
  app.use(
    '/device/positions',
    createDevicePositionsRouter({ config, users, access, progress, limiter, uploadLimiter: deps.devicePositionsLimiter ?? new AttemptLimiter(MAX_DEVICE_REQUESTS) }),
  );
  app.use(
    '/device/highlights',
    createDeviceHighlightsRouter({
      config,
      users,
      access,
      highlights: deps.highlights,
      limiter,
      uploadLimiter: deps.deviceHighlightsLimiter ?? new AttemptLimiter(MAX_DEVICE_REQUESTS),
    }),
  );
  app.use(
    '/device/shelves',
    createDeviceShelvesRouter({ config, users, access, shelves, limiter, uploadLimiter: deps.deviceShelvesLimiter ?? new AttemptLimiter(MAX_DEVICE_REQUESTS) }),
  );
  app.use(
    '/device/marks',
    createDeviceMarksRouter({ config, users, access, reviews: deps.reviews, limiter, uploadLimiter: deps.deviceMarksLimiter ?? new AttemptLimiter(MAX_DEVICE_REQUESTS) }),
  );
  app.use(
    '/device/received',
    createReceiptsRouter({
      config,
      users,
      access,
      books,
      limiter,
      uploadLimiter: deps.receiptLimiter ?? new AttemptLimiter(MAX_RECEIPTS),
    }),
  );
  app.use(
    '/device/annotations',
    createDeviceAnnotationsRouter({
      config,
      users,
      access,
      annotations,
      limiter,
      uploadLimiter: deps.journalLimiters?.annotations ?? new AttemptLimiter(MAX_JOURNAL_UPLOADS),
    }),
  );
  app.use(
    '/device/statistics',
    createDeviceStatisticsRouter({
      config,
      users,
      access,
      statistics,
      limiter,
      uploadLimiter: deps.journalLimiters?.statistics ?? new AttemptLimiter(MAX_JOURNAL_UPLOADS),
    }),
  );
  app.use(
    '/device/metadata',
    createDeviceMetadataRouter({
      config,
      users,
      access,
      proposals: deps.proposals,
      limiter,
      uploadLimiter: deps.journalLimiters?.metadata ?? new AttemptLimiter(MAX_JOURNAL_UPLOADS),
    }),
  );
  app.use(
    '/device/reviews',
    createDeviceReviewsRouter({
      config,
      users,
      access,
      reviews: deps.reviews,
      limiter,
      uploadLimiter: deps.journalLimiters?.reviews ?? new AttemptLimiter(MAX_JOURNAL_UPLOADS),
    }),
  );
  app.use(
    '/provider',
    createProviderRouter({
      config,
      tokens: deps.providerTokens,
      epub,
      progress,
      limiter: deps.providerLimiters?.failures ?? new AttemptLimiter(),
      uploadLimiter: deps.providerLimiters?.uploads ?? new AttemptLimiter(MAX_PROVIDER_BOOKS),
    }),
  );
  app.use(createKosyncRouter({ config, users, access, progress, limiter: kosyncLimiter }));

  // `share_target` du manifeste : le Service Worker de l'application installée prend cet envoi et ne laisse rien passer. S'il manque, le
  // formulaire arrive ici, d'où qu'il vienne : son contenu est ignoré, et la page demande de recommencer.
  app.post('/share', (_req, res) => {
    res.redirect(303, '/share?problem=lost');
  });

  const webDir = config.webDir;
  if (webDir) {
    app.get('/books/:id/read', createReaderPage(webDir));
    app.use(express.static(webDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET') {
        next();
        return;
      }
      res.sendFile(path.join(webDir, 'index.html'), (error) => {
        if (error) next(error);
      });
    });
  }

  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const { status, text, details } = toHttpError(error);
    const { retryAfter, ...body } = details;
    if (typeof retryAfter === 'number') res.setHeader('Retry-After', String(retryAfter));
    res.status(status).json({ error: text(errorLanguage(req, config.defaultLanguage)), ...body });
  });

  return app;
}
