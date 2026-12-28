import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { MARGIN_BYTES, freeBytes as readFreeBytes, nearestFolder } from './space.js';
import { measureBackup, writeBackup, type BackupSource } from './write.js';

export const SCHEDULES = ['off', 'daily', 'weekly'] as const;
export type Schedule = (typeof SCHEDULES)[number];

export interface BackupSettings {
  schedule: Schedule;
  /** Copies automatiques conservées. */
  keep: number;
  /** `false` : sans les fichiers des livres. */
  books: boolean;
}

type FailureCode = 'space' | 'folder' | 'failed';

export interface BackupCopy {
  name: string;
  size: number;
  /** Epoch en secondes. */
  created_at: number;
  books: boolean;
}

export interface BackupOverview {
  settings: BackupSettings;
  /** Une sauvegarde ou un téléchargement est en cours. */
  running: boolean;
  copies: BackupCopy[];
  last_success_at: number | null;
  failure: { code: FailureCode; at: number } | null;
  /** Dossier des copies automatiques, sur le même disque que les données ou non. */
  folder: { path: string; same_volume: boolean; free: number };
  /** Tailles avant compression. */
  size: { full: number; without_books: number };
}

interface SettingsRow {
  schedule: Schedule;
  keep: number;
  books: 0 | 1;
  last_success_at: number | null;
  last_failure_at: number | null;
  last_failure: FailureCode | null;
}

/** Ce qu'un ticket permet de télécharger, une seule fois. */
export type Download = { kind: 'new'; books: boolean } | { kind: 'copy'; name: string };

export interface ServerBackupsOptions {
  freeBytes?: (folder: string) => Promise<number>;
  now?: () => number;
}

const HOUR = 3600;
const PERIOD_SECONDS = { daily: 24 * HOUR, weekly: 7 * 24 * HOUR };
/** Délai avant de réessayer après un échec. */
const RETRY_SECONDS = 6 * HOUR;
const CHECK_MS = 10 * 60 * 1000;
const TICKET_SECONDS = 60;
const MAX_TICKETS = 20;

/** Seuls ces fichiers de `BACKUP_DIR` sont listés, servis ou supprimés. */
const COPY_NAME = /^elzevir-auto-\d{8}-\d{6}(-no-books)?\.zip$/;
const PARTIAL_NAME = /^elzevir-auto-.*\.zip\.part$/;

const stamp = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
const megabytes = (bytes: number): number => Math.ceil(bytes / (1024 * 1024));

/** Sauvegardes du serveur entier, une à la fois : téléchargements et copies automatiques. */
export class ServerBackups {
  private readonly freeBytes: (folder: string) => Promise<number>;
  private readonly now: () => number;
  private readonly tickets = new Map<string, { userId: number; expiresAt: number; download: Download }>();
  private readonly abort = new AbortController();
  private current: Promise<unknown> | null = null;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly source: BackupSource,
    options: ServerBackupsOptions = {},
  ) {
    this.freeBytes = options.freeBytes ?? readFreeBytes;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /** Une sauvegarde ou un téléchargement est en cours. */
  get running(): boolean {
    return this.current !== null;
  }

  async overview(): Promise<BackupOverview> {
    const { config } = this.source;
    const row = this.row();
    const [full, light, copies, free, data, folder] = await Promise.all([
      measureBackup(this.source, true),
      measureBackup(this.source, false),
      this.listCopies(),
      this.freeBytes(config.backupDir),
      stat(config.dataDir),
      stat(nearestFolder(config.backupDir)),
    ]);
    return {
      settings: { schedule: row.schedule, keep: row.keep, books: row.books === 1 },
      running: this.running,
      copies,
      last_success_at: row.last_success_at,
      failure: row.last_failure && row.last_failure_at !== null ? { code: row.last_failure, at: row.last_failure_at } : null,
      folder: { path: config.backupDir, same_volume: data.dev === folder.dev, free },
      size: { full: full.total, without_books: light.total },
    };
  }

  /** Une copie activée part aussitôt s'il n'y en a pas de récente. */
  configure({ schedule, keep, books }: BackupSettings): void {
    this.source.db
      .prepare('UPDATE server_backup_settings SET schedule = ?, keep = ?, books = ?, last_failure = NULL, last_failure_at = NULL')
      .run(schedule, keep, books ? 1 : 0);
    this.check();
  }

  /** Copies automatiques présentes, la plus récente d'abord. */
  async listCopies(): Promise<BackupCopy[]> {
    const { backupDir } = this.source.config;
    const names = await readdir(backupDir).catch(() => [] as string[]);
    const copies = await Promise.all(
      names
        .filter((name) => COPY_NAME.test(name))
        .map(async (name) => {
          const info = await stat(path.join(backupDir, name)).catch(() => null);
          return info?.isFile() ? { name, size: info.size, created_at: Math.floor(info.mtimeMs / 1000), books: !name.includes('-no-books') } : null;
        }),
    );
    return copies.filter((copy) => copy !== null).sort((a, b) => (a.name < b.name ? 1 : -1));
  }

  async removeCopy(name: string): Promise<void> {
    await rm(await this.findCopy(name), { force: true });
  }

  /** Vérifie que le téléchargement est possible et rend de quoi le lancer, une fois, dans la minute. */
  async issueTicket(userId: number, download: Download): Promise<string> {
    if (download.kind === 'copy') await this.findCopy(download.name);
    else {
      if (this.current) throw new HttpError(409, 'serverBackup.running');
      await this.assertSpace(download.books, null);
    }
    const now = this.now();
    for (const [key, { expiresAt }] of this.tickets) if (expiresAt <= now) this.tickets.delete(key);
    const [oldest] = this.tickets.keys();
    if (this.tickets.size >= MAX_TICKETS && oldest !== undefined) this.tickets.delete(oldest);
    const ticket = randomBytes(32).toString('base64url');
    this.tickets.set(ticket, { userId, expiresAt: now + TICKET_SECONDS, download });
    return ticket;
  }

  redeemTicket(userId: number, ticket: string): Download {
    const found = this.tickets.get(ticket);
    if (!found || found.userId !== userId || found.expiresAt <= this.now()) throw new HttpError(404, 'serverBackup.badTicket');
    this.tickets.delete(ticket);
    return found.download;
  }

  /** Chemin d'une copie automatique, dont le nom est vérifié. */
  async findCopy(name: string): Promise<string> {
    if (!(await this.listCopies()).some((copy) => copy.name === name)) throw new HttpError(404, 'serverBackup.notFound');
    return path.join(this.source.config.backupDir, name);
  }

  fileName(books: boolean, automatic = false): string {
    return `elzevir-${automatic ? 'auto-' : ''}${stamp(this.now())}${books ? '' : '-no-books'}.zip`;
  }

  /** Écrit une sauvegarde dans `output`. `prepare` est appelé une fois la place obtenue, avant le premier octet. */
  write(books: boolean, output: Writable, prepare: () => void = () => undefined): Promise<void> {
    return this.exclusive(async () => {
      prepare();
      await this.writeTo(books, output);
    });
  }

  /** Fait la copie automatique si elle est due. N'échoue jamais : le résultat est noté pour le site. */
  async runIfDue(): Promise<void> {
    const row = this.row();
    if (row.schedule === 'off' || this.current || this.abort.signal.aborted) return;
    const now = this.now();
    // Une date future vient d'une horloge corrigée depuis : elle ne doit pas suspendre les copies.
    const since = (at: number | null): number => (at === null || at > now ? Infinity : now - at);
    if (since(row.last_success_at) < PERIOD_SECONDS[row.schedule] || since(row.last_failure_at) < RETRY_SECONDS) return;
    try {
      await this.exclusive(() => this.makeCopy(row.books === 1, row.keep));
      this.source.db.prepare('UPDATE server_backup_settings SET last_success_at = ?, last_failure = NULL, last_failure_at = NULL').run(this.now());
    } catch (error) {
      if (this.abort.signal.aborted) return;
      const { code } = error as NodeJS.ErrnoException;
      const full = code === 'ENOSPC' || code === 'EDQUOT' || (error instanceof HttpError && error.status === 507);
      const failure: FailureCode = full ? 'space' : ['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST'].includes(code ?? '') ? 'folder' : 'failed';
      this.source.db.prepare('UPDATE server_backup_settings SET last_failure = ?, last_failure_at = ?').run(failure, this.now());
      console.error('[sauvegarde] Copie automatique impossible :', error instanceof HttpError ? error.text('fr') : error);
    }
  }

  /** Vérifie toutes les dix minutes si une copie est due. */
  start(): void {
    this.timer = setInterval(() => this.check(), CHECK_MS);
    this.timer.unref();
    this.check();
  }

  /** Interrompt la sauvegarde en cours et attend qu'elle ait rendu la base. */
  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.abort.abort(new Error('server stopping'));
    await this.current?.catch(() => undefined);
  }

  private check(): void {
    this.runIfDue().catch((error: unknown) => console.error('[sauvegarde]', error));
  }

  private row(): SettingsRow {
    return this.source.db.prepare<[], SettingsRow>('SELECT * FROM server_backup_settings').get()!;
  }

  private async exclusive(task: () => Promise<void>): Promise<void> {
    if (this.current) throw new HttpError(409, 'serverBackup.running');
    const running = task();
    this.current = running;
    try {
      await running;
    } finally {
      this.current = null;
    }
  }

  /** `folder` : où l'archive sera écrite, `null` si elle part sur le réseau. */
  private async assertSpace(books: boolean, folder: string | null): Promise<void> {
    const { tmpDir } = this.source.config;
    const { total, temporary } = await measureBackup(this.source, books);
    const sameDisk = folder !== null && (await stat(folder)).dev === (await stat(tmpDir)).dev;
    const checks: Array<[string, number]> = [[tmpDir, temporary + (sameDisk ? total : 0)]];
    if (folder !== null && !sameDisk) checks.push([folder, total]);
    for (const [where, bytes] of checks) {
      const needed = bytes + MARGIN_BYTES;
      const free = await this.freeBytes(where);
      if (free < needed) throw new HttpError(507, msg('serverBackup.space', { needed: megabytes(needed), free: megabytes(free) }));
    }
  }

  private async writeTo(books: boolean, output: Writable): Promise<void> {
    const workDir = path.join(this.source.config.tmpDir, `sauvegarde-${randomUUID()}`);
    try {
      await mkdir(workDir, { recursive: true, mode: 0o700 });
      await writeBackup(this.source, { books, output, signal: this.abort.signal, workDir });
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  private async makeCopy(books: boolean, keep: number): Promise<void> {
    const { backupDir } = this.source.config;
    await mkdir(backupDir, { recursive: true, mode: 0o700 });
    for (const name of await readdir(backupDir)) if (PARTIAL_NAME.test(name)) await rm(path.join(backupDir, name), { force: true });
    await this.assertSpace(books, backupDir);
    const destination = path.join(backupDir, this.fileName(books, true));
    const partial = `${destination}.part`;
    try {
      // L'archive contient les empreintes des mots de passe : lisible par le serveur seul.
      await this.writeTo(books, createWriteStream(partial, { flags: 'wx', mode: 0o600 }));
      const file = await open(partial, 'r+');
      await file.sync().finally(() => file.close());
      await rename(partial, destination);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    for (const { name } of (await this.listCopies()).slice(keep)) await rm(path.join(backupDir, name), { force: true });
    process.stdout.write(`[sauvegarde] Copie automatique : ${destination}\n`);
  }
}
