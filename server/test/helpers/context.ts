import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import { createApp, createBulkEditor, createMarking, createModules, type AppDeps } from '../../src/app.js';
import { AttemptLimiter } from '../../src/auth/bruteforce.js';
import { hashPassword } from '../../src/auth/password.js';
import { SessionService } from '../../src/auth/session.js';
import { bootstrapAdmin } from '../../src/bootstrap.js';
import { ensureDataDirs, loadConfig, type Config } from '../../src/config.js';
import { openDatabase, type Db } from '../../src/db.js';
import { md5String } from '../../src/epub/hash.js';
import type { EpubContext } from '../../src/epub/types.js';
import { AnnotationsRepo } from '../../src/repos/annotations.js';
import { HighlightsRepo } from '../../src/repos/highlights.js';
import { ProposalsRepo } from '../../src/repos/proposals.js';
import { BackupsRepo } from '../../src/repos/backups.js';
import { BooksRepo } from '../../src/repos/books.js';
import { BulkEditsRepo } from '../../src/repos/bulk-edits.js';
import { DeviceAccessRepo } from '../../src/repos/device-access.js';
import { DeviceLibraryRepo } from '../../src/repos/device-library.js';
import { DevicesRepo } from '../../src/repos/devices.js';
import { DuplicatesRepo } from '../../src/repos/duplicates.js';
import { FontsRepo } from '../../src/repos/fonts.js';
import { InventoriesRepo } from '../../src/repos/inventories.js';
import type { BulkEditor, BulkEditorDeps } from '../../src/library/bulk-edit.js';
import type { LibraryMarking, LibraryMarkingDeps } from '../../src/library/marking.js';
import type { ModuleManager, ModuleTimings } from '../../src/modules/manager.js';
import { MarkingRepo } from '../../src/repos/marking.js';
import { ModulesRepo } from '../../src/repos/modules.js';
import { ProgressRepo } from '../../src/repos/progress.js';
import { ProviderTokensRepo } from '../../src/repos/provider-tokens.js';
import { ReviewsRepo } from '../../src/repos/reviews.js';
import { SeriesGapsRepo } from '../../src/repos/series-gaps.js';
import { ShelvesRepo } from '../../src/repos/shelves.js';
import { StatisticsRepo } from '../../src/repos/statistics.js';
import { ServerBackups, type ServerBackupsOptions } from '../../src/server-backup/service.js';
import { UsersRepo } from '../../src/repos/users.js';

export const ADMIN_USER = 'admin';
export const ADMIN_PASSWORD = 'correct horse battery staple';
export const MEMBER_USER = 'lectrice';
export const MEMBER_PASSWORD = 'une phrase de passe très longue';

export interface TestContext {
  config: Config;
  db: Db;
  users: UsersRepo;
  books: BooksRepo;
  shelves: ShelvesRepo;
  sessions: SessionService;
  limiter: AttemptLimiter;
  epub: EpubContext;
  modules: ModuleManager;
  serverBackups: ServerBackups;
  marking: LibraryMarking;
  bulkEditor: BulkEditor;
  app: Express;
  adminId: number;
  memberId: number;
  baseUrl: string;
  close: () => Promise<void>;
}

/** Instance complète (base SQLite sur fichier temporaire, serveur HTTP sur un port libre). */
export async function createTestContext(
  envOverrides: Record<string, string> = {},
  { moduleTimings, backupOptions, markingOptions, bulkEditOptions, ...overrides }: Partial<AppDeps> & {
    moduleTimings?: Partial<ModuleTimings>;
    backupOptions?: ServerBackupsOptions;
    bulkEditOptions?: Pick<BulkEditorDeps, 'freeBytes' | 'waitMs'>;
    markingOptions?: Pick<LibraryMarkingDeps, 'freeBytes' | 'waitMs'>;
  } = {},
): Promise<TestContext> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'elzevir-test-'));
  const config = loadConfig({
    DATA_DIR: dataDir,
    ADMIN_USER,
    ADMIN_PASSWORD,
    TRUST_PROXY: '0',
    ...envOverrides,
  } as NodeJS.ProcessEnv);
  ensureDataDirs(config);
  const db = openDatabase(config.databasePath);
  const users = new UsersRepo(db);
  await bootstrapAdmin(users, config);
  const adminId = users.findByUsername(ADMIN_USER)?.id ?? 0;
  const member = users.create({
    username: MEMBER_USER,
    passwordHash: await hashPassword(MEMBER_PASSWORD),
    syncKeyMd5: md5String(MEMBER_PASSWORD),
    role: 'member',
  });
  const books = new BooksRepo(db);
  const shelves = new ShelvesRepo(db);
  const secret = SessionService.loadSecret(config.dataDir);
  const sessions = new SessionService(db, secret, config.sessionTtlDays);
  const limiter = new AttemptLimiter();
  const progress = new ProgressRepo(db);
  const modules = createModules({ config, users, books, progress }, new ModulesRepo(db), moduleTimings);
  const serverBackups = new ServerBackups({ config, db }, backupOptions);
  const marking = createMarking({ config, books, serverBackups }, new MarkingRepo(db), markingOptions);
  const bulkEditor = createBulkEditor({ config, books, serverBackups }, new BulkEditsRepo(db), bulkEditOptions);
  const app = createApp({
    marking,
    bulkEditor,
    serverBackups,
    config,
    users,
    deviceAccess: new DeviceAccessRepo(db, secret),
    devices: new DevicesRepo(db),
    deviceLibrary: new DeviceLibraryRepo(db),
    duplicates: new DuplicatesRepo(db, books),
    gaps: new SeriesGapsRepo(db),
    reviews: new ReviewsRepo(db),
    books,
    shelves,
    sessions,
    limiter,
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
    ...overrides,
  });
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const { port } = server.address() as AddressInfo;
  return {
    config,
    db,
    users,
    books,
    shelves,
    sessions,
    limiter,
    modules,
    serverBackups,
    marking,
    bulkEditor,
    app,
    adminId,
    memberId: member.id,
    epub: { tmpDir: config.tmpDir, booksDir: config.booksDir, coversDir: config.coversDir, books },
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await serverBackups.stop();
      await marking.shutdown();
      await bulkEditor.shutdown();
      await modules.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export interface ApiResponse {
  status: number;
  headers: Headers;
  body: unknown;
}

export class ApiClient {
  cookie = '';

  constructor(private readonly baseUrl: string) {}

  async request(method: string, url: string, init: { json?: unknown; form?: FormData } = {}): Promise<ApiResponse> {
    const headers: Record<string, string> = {};
    if (this.cookie) headers['cookie'] = this.cookie;
    let body: string | FormData | undefined;
    if (init.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.json);
    } else if (init.form) {
      body = init.form;
    }
    const response = await fetch(`${this.baseUrl}${url}`, { method, headers, ...(body !== undefined ? { body } : {}) });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text.length > 0 ? (JSON.parse(text) as unknown) : null;
    } catch {
      parsed = text;
    }
    return { status: response.status, headers: response.headers, body: parsed };
  }

  async login(username: string, password: string): Promise<ApiResponse> {
    const response = await this.request('POST', '/api/auth/login', { json: { username, password } });
    const setCookie = response.headers.get('set-cookie');
    if (response.status === 200 && setCookie) this.cookie = setCookie.split(';')[0] ?? '';
    return response;
  }

  upload(epub: Buffer, fileName = 'livre.epub'): Promise<ApiResponse> {
    const form = new FormData();
    form.append('file', new Blob([epub], { type: 'application/epub+zip' }), fileName);
    return this.request('POST', '/api/books', { form });
  }
}

/** Dépose un fichier dans `DATA_DIR/tmp` comme le ferait la réception multipart, et retourne son chemin. */
export function stageUpload(context: TestContext, content: Buffer): string {
  const filePath = path.join(context.config.tmpDir, `upload-${Math.random().toString(16).slice(2)}`);
  writeFileSync(filePath, content);
  return filePath;
}
