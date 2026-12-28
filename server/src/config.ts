import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { LANGUAGE_CODES, findLanguage, type LanguageCode } from './i18n/languages.js';
import { isInsideBackup } from './server-backup/content.js';
import { LIBRARY_MODES, type LibraryMode } from './repos/library.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface Config {
  port: number;
  dataDir: string;
  tmpDir: string;
  booksDir: string;
  coversDir: string;
  /** Polices des comptes, à installer sur leurs liseuses. */
  fontsDir: string;
  /** Code et données des modules installés. */
  modulesDir: string;
  /** Copies automatiques du serveur entier (défaut : `DATA_DIR/backups`). */
  backupDir: string;
  /** Autorise l'installation et le chargement de modules : du code exécuté dans le serveur (défaut : false). */
  modulesEnabled: boolean;
  databasePath: string;
  adminUser: string | null;
  adminPassword: string | null;
  sessionTtlDays: number;
  /** Durée de rétention des livres dans la corbeille avant purge automatique, en jours. */
  trashRetentionDays: number;
  /** Nombre de proxys de confiance devant l'application (0 = aucun). */
  trustProxy: number;
  /** Autorise OPDS en HTTP non chiffré (développement local uniquement ; défaut : false). */
  opdsAllowHttp: boolean;
  /** Clé Google Books ; `null` : la source est « non configurée ». Ne jamais la journaliser ni la renvoyer. */
  googleBooksApiKey: string | null;
  /** Adresses des sources de métadonnées, remplaçables pour les tests. */
  openLibraryUrl: string;
  openLibraryCoversUrl: string;
  googleBooksUrl: string;
  googleCoversUrl: string;
  /** Langue du catalogue OPDS et des erreurs quand ni le compte ni la requête n'en choisissent une. */
  defaultLanguage: LanguageCode;
  /** Bibliothèques séparées, avec partage livre par livre, ou bibliothèque commune à tous les comptes. */
  libraryMode: LibraryMode;
  /** Dossier du front compilé, `null` s'il n'existe pas (mode API seule). */
  webDir: string | null;
}

function parseInteger(name: string, raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} doit être un entier compris entre ${min} et ${max} (valeur reçue : « ${raw} »).`);
  }
  return value;
}

function parseBoolean(name: string, raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new ConfigError(`${name} doit valoir « true » ou « false » (valeur reçue : « ${raw} »).`);
}

function parseLanguage(name: string, raw: string | undefined, fallback: LanguageCode): LanguageCode {
  if (raw === undefined || raw.trim() === '') return fallback;
  const language = findLanguage(raw.trim());
  if (language === null) {
    throw new ConfigError(`${name} doit être l'une des langues disponibles : ${LANGUAGE_CODES.join(', ')} (valeur reçue : « ${raw} »).`);
  }
  return language;
}

function parseLibraryMode(name: string, raw: string | undefined): LibraryMode {
  const value = raw?.trim().toLowerCase() || 'private';
  const mode = LIBRARY_MODES.find((known) => known === value);
  if (mode === undefined) {
    throw new ConfigError(`${name} doit valoir « ${LIBRARY_MODES.join(' » ou « ')} » (valeur reçue : « ${raw} »).`);
  }
  return mode;
}

function parseBaseUrl(name: string, raw: string | undefined, fallback: string): string {
  const value = raw?.trim() || fallback;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url === null || !['http:', 'https:'].includes(url.protocol) || url.search !== '' || url.hash !== '' || url.username !== '') {
    throw new ConfigError(`${name} doit être une adresse http(s) sans paramètre.`);
  }
  return url.href.replace(/\/+$/, '');
}

function emptyToNull(value: string | undefined): string | null {
  return value !== undefined && value.trim() !== '' ? value : null;
}

function parseBackupDir(raw: string | undefined, dataDir: string): string {
  const folder = path.resolve(raw?.trim() || path.join(dataDir, 'backups'));
  if (isInsideBackup(dataDir, folder)) throw new ConfigError('BACKUP_DIR ne peut pas être dans un dossier sauvegardé (books, covers, fonts, modules) ni dans tmp.');
  return folder;
}

/** Lit la configuration depuis les variables d'environnement. */
export function loadConfig(env: NodeJS.ProcessEnv, webDirCandidate?: string): Config {
  const dataDir = path.resolve(env['DATA_DIR']?.trim() || './data');
  const webDirEnv = env['WEB_DIR']?.trim() || webDirCandidate;
  const webDir = webDirEnv && existsSync(path.join(webDirEnv, 'index.html')) ? path.resolve(webDirEnv) : null;
  return {
    port: parseInteger('PORT', env['PORT'], 3000, 1, 65535),
    dataDir,
    tmpDir: path.join(dataDir, 'tmp'),
    booksDir: path.join(dataDir, 'books'),
    coversDir: path.join(dataDir, 'covers'),
    fontsDir: path.join(dataDir, 'fonts'),
    modulesDir: path.join(dataDir, 'modules'),
    backupDir: parseBackupDir(env['BACKUP_DIR'], dataDir),
    modulesEnabled: parseBoolean('MODULES_ENABLED', env['MODULES_ENABLED'], false),
    databasePath: path.join(dataDir, 'elzevir.db'),
    adminUser: emptyToNull(env['ADMIN_USER']?.trim()),
    adminPassword: emptyToNull(env['ADMIN_PASSWORD']),
    sessionTtlDays: parseInteger('SESSION_TTL_DAYS', env['SESSION_TTL_DAYS'], 30, 1, 365),
    trashRetentionDays: parseInteger('TRASH_RETENTION_DAYS', env['TRASH_RETENTION_DAYS'], 30, 1, 365),
    trustProxy: parseInteger('TRUST_PROXY', env['TRUST_PROXY'], 1, 0, 10),
    opdsAllowHttp: parseBoolean('OPDS_ALLOW_HTTP', env['OPDS_ALLOW_HTTP'], false),
    googleBooksApiKey: emptyToNull(env['GOOGLE_BOOKS_API_KEY']?.trim()),
    openLibraryUrl: parseBaseUrl('OPENLIBRARY_URL', env['OPENLIBRARY_URL'], 'https://openlibrary.org'),
    openLibraryCoversUrl: parseBaseUrl('OPENLIBRARY_COVERS_URL', env['OPENLIBRARY_COVERS_URL'], 'https://covers.openlibrary.org'),
    googleBooksUrl: parseBaseUrl('GOOGLE_BOOKS_URL', env['GOOGLE_BOOKS_URL'], 'https://www.googleapis.com'),
    googleCoversUrl: parseBaseUrl('GOOGLE_COVERS_URL', env['GOOGLE_COVERS_URL'], 'https://books.google.com'),
    defaultLanguage: parseLanguage('DEFAULT_LANGUAGE', env['DEFAULT_LANGUAGE'], 'fr'),
    libraryMode: parseLibraryMode('LIBRARY_MODE', env['LIBRARY_MODE']),
    webDir,
  };
}

export function ensureDataDirs(config: Config): void {
  for (const dir of [config.dataDir, config.tmpDir, config.booksDir, config.coversDir, config.fontsDir]) {
    mkdirSync(dir, { recursive: true });
  }
}
