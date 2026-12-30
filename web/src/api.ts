import type { DateFormat, TimeFormat } from './dateFormats';
import { getLanguage, t } from './i18n/language';
import type { LanguageChoice } from './i18n/languages';
import type { LibraryMode } from './sharing';

export type Role = 'admin' | 'member';

export type BookStatus = 'to_read' | 'reading' | 'read' | 'archived';

export const BOOK_STATUS_LIST: readonly BookStatus[] = ['to_read', 'reading', 'read', 'archived'];

export type BookFormat = 'epub' | 'cbz';

/** Réglages du compte, valables sur tous ses appareils. */
export interface AccountSettings {
  /** Vaut aussi pour le catalogue OPDS. */
  language: LanguageChoice;
  date_format: DateFormat;
  time_format: TimeFormat;
  /** Marque à envoyer le tome suivant d'un livre terminé. */
  auto_next_volume: boolean;
  /** Les surlignages du lecteur web vont sur les liseuses. */
  highlights_to_device: boolean;
  /** Les étagères deviennent des collections sur les liseuses. */
  shelves_to_device: boolean;
  /** « Lu » et la note donnés sur le site vont sur les liseuses. */
  marks_to_device: boolean;
  /** Guide « Pour commencer » dans la bibliothèque ; les administrateurs seuls le voient. */
  show_guide: boolean;
  /** Application déjà ouverte, installée, sur un téléphone ou une tablette. */
  app_installed: boolean;
}

export interface UserSession extends AccountSettings {
  id: number;
  username: string;
  role: Role;
  sync_key_md5?: string;
  /** Mot de passe temporaire : rien d'autre n'est permis avant d'en avoir choisi un. */
  must_change_password: boolean;
  /** Réglage du serveur. */
  library_mode: LibraryMode;
  /** Absente d'un serveur plus ancien que la page. */
  server_version?: string;
}

/** Compte vu par un administrateur. */
export interface Account {
  id: number;
  username: string;
  role: Role;
  must_change_password: boolean;
  /** Livres ajoutés par ce compte, hors corbeille puis dans la corbeille. */
  book_count: number;
  trash_count: number;
  /** Parmi eux, ceux qu'aucun autre compte n'a ajoutés. */
  sole_book_count: number;
  sole_trash_count: number;
}

/** Réponse à une création ou à une réinitialisation : seul moment où le mot de passe temporaire est lisible. */
export interface AccountWithPassword extends Account {
  temporary_password: string;
}

/** Sort des livres d'un compte supprimé : repris par l'administrateur, ou effacés. */
export type BookDisposal = 'transfer' | 'delete';

/** Jeton d'envoi, sans sa valeur. Dates en secondes (epoch). */
export interface ProviderToken {
  id: number;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

/** Document d'une sauvegarde de liseuse, à enregistrer par le navigateur. */
export const backupFileUrl = (id: number): string => `/api/backups/${id}/file`;

/** Accès d'une liseuse associée par code, sans sa valeur. Dates en secondes (epoch). */
export interface DeviceAccess {
  id: number;
  name: string;
  model: string;
  /** Identité de la liseuse ; `null` : ancien plugin, ou liseuse oubliée. */
  device_id: string | null;
  created_at: number;
  last_used_at: number | null;
}

/** Liseuse qui affiche un code et attend d'être confirmée. */
export interface PendingPairing {
  name: string;
  model: string;
  /** Secondes. */
  expires_in: number;
  /** Elle a déjà un accès à ce compte : il sera remplacé. */
  replaces: boolean;
}

/** Police du compte, installée sur ses liseuses par le module KOReader. */
export interface DeviceFont {
  id: number;
  family: string;
  style: string;
  size: number;
}

export type ModuleProblem = 'crashed' | 'start_failed' | 'incomplete';

/** Module installé sur le serveur. Dates en secondes (epoch). */
export interface ServerModule {
  id: string;
  name: string;
  version: string;
  state: 'running' | 'failed' | 'disabled';
  problem: { code: ModuleProblem; detail: string | null } | null;
  /** Compte qui reçoit les livres ; `null` s'il a été supprimé. */
  user_id: number | null;
  /** `value` est `null` pour un secret, que le serveur ne renvoie jamais. */
  settings: Array<{ key: string; label: string; type: 'text' | 'secret'; required: boolean; value: string | null; is_set: boolean }>;
  last_run: { at: number; ok: boolean } | null;
  installed_at: number;
  /** Panneau du module, s'il en a un. */
  ui: { title: string } | null;
  /** Entrée du module dans le menu ; `label` vide : son nom. */
  menu: { shown: boolean; label: string };
}

export interface ModuleChange {
  enabled?: boolean;
  user_id?: number;
  /** Seuls ces réglages changent ; un texte vide efface la valeur. */
  settings?: Record<string, string>;
  menu?: { shown?: boolean; label?: string };
}

export interface ModuleLogEntry {
  id: number;
  logged_at: number;
  /** Évènement constaté par le serveur ; `null` : message du module. */
  code: 'started' | 'stopped' | 'task_failed' | 'request_failed' | ModuleProblem | null;
  message: string;
}

export interface Author {
  name: string;
  file_as: string;
}

export interface BookShelfRef {
  id: number;
  name: string;
}

export interface ShelfSummary {
  id: number;
  name: string;
  position: number;
  book_count: number;
  /** Étagère automatique ; `null` : rangée à la main. */
  rule: ShelfRule | null;
}

/** Critères d'une étagère automatique : tous comptent ; une seule des étiquettes suffit. */
export interface ShelfRule {
  tags?: string[];
  author?: string;
  series?: string;
  language?: string;
  status?: BookStatus;
  format?: BookFormat;
  /** Note au moins égale. */
  rating?: number;
}

export interface TagSummary {
  tag: string;
  count: number;
}

/** Correction commune à plusieurs livres ; une clé absente laisse la valeur de chacun. */
export interface BulkChanges {
  authors?: string[];
  series?: string | null;
  language?: string | null;
  add_tags?: string[];
  remove_tags?: string[];
}

/** Correction de plusieurs livres, faite par le serveur en tâche de fond. Dates en secondes (epoch). */
export interface BulkEdit {
  state: 'running' | 'stopped' | 'interrupted' | 'space' | 'error' | 'done';
  total: number;
  processed: number;
  /** En pause, le temps d'une sauvegarde du serveur. */
  waiting: boolean;
  issues: Array<{ id: number; title: string; reason: 'databaseOnly' | 'forbidden' | 'damaged' | 'missing' | 'error' }>;
}

export interface SeriesSummary {
  series: string;
  count: number;
  /** Tomes manquants : suites de numéros, bornes comprises. */
  missing: Array<[number, number]>;
  /** Il en manque, mais tous sont ignorés. */
  ignored: boolean;
}

export interface TrashBook {
  id: number;
  title: string;
  authors: Author[];
  format: BookFormat;
  deleted_at: string;
  purge_at: string;
}

/** Partage d'un livre : avec tous les comptes, ou avec ceux-ci ; liste vide, avec personne. */
export type Share = 'all' | readonly number[];

/** Compte avec qui l'on peut partager. */
export interface ShareAccount {
  id: number;
  username: string;
}

export interface Book {
  id: number;
  title: string;
  sort_title: string;
  authors: Author[];
  series: string | null;
  series_index: number | null;
  language: string | null;
  isbn: string | null;
  publisher: string | null;
  published_date: string | null;
  description: string | null;
  /** Genres et étiquettes. */
  tags: string[];
  file_hash_md5: string;
  file_size: number;
  format: BookFormat;
  /** Sens de lecture d'une bande dessinée, `null` s'il n'est pas connu. */
  reading_direction: 'ltr' | 'rtl' | null;
  /** Faux si la fiche corrigée n'a pas pu être écrite dans le fichier : la liseuse garde l'ancienne. */
  details_in_file: boolean;
  has_cover: boolean;
  status: BookStatus;
  status_source: 'manual' | 'kosync';
  sync_enabled: boolean;
  /** Dernier téléchargement complet par la liseuse (date SQL, UTC). */
  sent_at: string | null;
  deleted_at: string | null;
  added_at: string;
  updated_at: string;
  /** Partagé par ce compte, avec tous les autres ou avec `shared_with` comptes choisis (0 : tous). */
  shared: boolean;
  shared_with: number;
  /** Visible aussi grâce à un autre compte. */
  shared_elsewhere: boolean;
  /** Droits de ce compte, contrôlés par le serveur. */
  can_edit: boolean;
  can_share: boolean;
  can_delete: boolean;
  shelves: BookShelfRef[];
  /** Note de 1 à 5, vue de ce compte seul. */
  rating: number | null;
}

/** Passage surligné ou note, venus d'une liseuse ou du lecteur web. */
export interface Highlight {
  id: string;
  book_id: number;
  /** `null` pour une note posée sur une page. */
  text: string | null;
  note: string | null;
  chapter: string | null;
  page: string | null;
  /** `AAAA-MM-JJ HH:MM:SS`, à l'heure de la liseuse. */
  created_at: string | null;
  source: 'site' | 'device';
  /** Couleur et trait de KOReader. */
  color: string | null;
  drawer: string | null;
  can_edit: boolean;
}

/** Surlignage avec de quoi le retrouver dans le livre. */
export interface PlacedHighlight extends Highlight {
  cfi: string | null;
  pos0: string | null;
  pos1: string | null;
}

export interface NewHighlight extends Pick<PlacedHighlight, 'pos0' | 'pos1' | 'note' | 'chapter'> {
  cfi: string;
  section: number;
  fraction: number;
  text: string;
  color: string;
}

export interface HighlightList {
  total: number;
  items: Highlight[];
  /** Livres des citations de `items`. */
  books: Array<{ id: number; title: string; authors: Array<{ name: string }> }>;
  /** Livre demandé, s'il y en a un. */
  book: { id: number; title: string } | null;
}

export interface HighlightFilter {
  book?: number | null;
  q?: string;
}

/** Lecture d'un jour (`AAAA-MM-JJ`, à l'heure de la liseuse). */
export interface ReadingDay {
  day: string;
  seconds: number;
  pages: number;
}

export interface BookTime {
  /** `null` : livres absents de la bibliothèque, réunis. */
  id: number | null;
  title: string | null;
  seconds: number;
  pages: number;
}

export interface AuthorTime {
  name: string;
  finished: number;
  seconds: number;
}

export interface MonthReading {
  /** De 1 à 12. */
  month: number;
  finished: number;
  seconds: number;
  pages: number;
}

export interface Statistics {
  years: number[];
  year: number;
  /** Toutes années réunies. */
  total_seconds: number;
  days: ReadingDay[];
  books: BookTime[];
  finished: Array<{ id: number; title: string; day: string }>;
  /** Livres à terminer dans l'année. */
  goal: number | null;
  /** Le plus de livres terminés d'abord, puis le plus lu. */
  authors: AuthorTime[];
  months: MonthReading[];
}

export interface BookHash {
  hash_md5: string;
  is_current: number;
}

export interface BookProgress {
  /** De 0 à 1. */
  percentage: number;
  device: string;
  /** Epoch en secondes. */
  updated_at: number;
}

/** Liseuse associée par un code, à qui un envoi peut être destiné. */
export interface SendDevice {
  id: number;
  name: string;
  model: string;
}

/** Envoi à une liseuse associée. */
export interface SendTarget {
  id: number;
  pending: boolean;
  /** Demande d'envoi en attente : epoch en secondes. */
  queued_at: number | null;
  /** Dernière réception par cette liseuse : epoch en secondes. */
  received_at: number | null;
}

/** Livre tel que renvoyé par la liste ; les réponses aux modifications ne portent pas la progression. */
export interface ListedBook extends Book {
  progress: BookProgress | null;
  /** Dans un inventaire de liseuse, ou envoyé depuis le dernier. */
  on_device: boolean;
  send_targets: SendTarget[];
}

/** Liseuse d'où viennent des données. Sans identité (`null`) : envoyées par un ancien plugin, qui n'a que `device`. */
export interface DeviceSource {
  device: string;
  device_id: string | null;
  name: string | null;
  model: string | null;
}

/** Liseuse où un livre a été vu, à la date de son dernier inventaire. */
export interface DeviceSighting extends DeviceSource {
  /** Epoch en secondes. */
  seen_at: number;
}

export interface BookDetail extends ListedBook {
  /** La plus récemment vue d'abord. */
  devices: DeviceSighting[];
  has_device: boolean;
  send_devices: SendDevice[];
  /** Dernier choix d'envoi ; `null` : toutes. */
  send_choice: number[] | null;
  hashes: BookHash[];
  probable_duplicate: ProbableDuplicate | null;
  /** Avis, vu de ce compte seul. */
  review: string | null;
}

export type DuplicateReason = 'identifier' | 'isbn' | 'title';

/** Livre d'un groupe de doublons, avec de quoi choisir celui que l'on garde. */
export interface DuplicateBook extends Book {
  progress: BookProgress | null;
  on_device: boolean;
  highlights: number;
  reading_seconds: number;
  /** Faux : reçu d'un autre compte, ou partagé aussi par un autre. Il ne peut qu'être gardé. */
  can_remove: boolean;
  /** Deux livres d'un groupe où ce numéro diffère ont le même ISBN, mais des titres nettement différents. */
  cluster: number;
}

export interface DuplicateGroup {
  reasons: DuplicateReason[];
  books: DuplicateBook[];
}

/** Autre livre de la bibliothèque dont le fichier importé portait l'identifiant. */
export interface ProbableDuplicate {
  id: number;
  title: string;
}

/** Modification faite sur une liseuse, à accepter ou à ignorer. */
export interface MetadataProposal {
  id: number;
  field: 'title' | 'authors' | 'series' | 'series_index' | 'language' | 'description';
  before: string | number | string[] | null;
  after: string | number | string[];
}

/** Propositions d'une liseuse pour un livre. */
export interface MetadataProposalGroup {
  book: { id: number; title: string; can_edit: boolean };
  /** `null` : liseuse oubliée depuis. */
  device: string | null;
  /** Epoch en secondes. */
  received_at: number;
  proposals: MetadataProposal[];
}

export type MarkingReason = 'damaged' | 'format' | 'archive' | 'comicInfo' | 'changed' | 'missing' | 'error';

/** « Marquer la bibliothèque », tous comptes confondus. */
export interface LibraryMarking {
  /** `null` : jamais lancé. `interrupted` : arrêt du serveur ; `space` : disque plein. */
  run: { state: 'running' | 'stopped' | 'interrupted' | 'space' | 'error' | 'done'; started_at: number; finished_at: number | null } | null;
  /** En pause, le temps d'une sauvegarde du serveur. */
  waiting: boolean;
  total: number;
  marked: number;
  unmodifiable: number;
  failed: number;
  /** Livres laissés intacts, parmi ceux que l'on voit. */
  issues: Array<{ id: number; title: string; reason: MarkingReason }>;
}

export interface BookListResponse {
  items: ListedBook[];
  total: number;
  page: number;
  perPage: number;
  /** Un livre au moins, corbeille comprise, quels que soient les filtres. */
  has_books: boolean;
  /** Une liseuse au moins s'est déjà manifestée. */
  has_device: boolean;
  send_devices: SendDevice[];
  send_choice: number[] | null;
}

/** Livres reçus d'un autre compte, ou que l'on partage. */
export type ShareFilter = 'received' | 'given';

/** Livres à envoyer (`pending`), présents sur une liseuse, ou sur aucune. */
export type DeviceFilter = 'pending' | 'present' | 'absent';

/** Note demandée, ou livres sans note. */
export type RatingFilter = 1 | 2 | 3 | 4 | 5 | 'none';

/** Ordre de la liste ; par défaut, le plus récemment ajouté d'abord. */
export type BookSort = 'added' | 'rating';

export interface BookListParams {
  page?: number;
  perPage?: number;
  status?: BookStatus;
  series?: string;
  tag?: string;
  shelf_id?: number;
  q?: string;
  share?: ShareFilter;
  device?: DeviceFilter;
  format?: BookFormat;
  rating?: RatingFilter;
  sort?: BookSort;
}

export interface BookPatch {
  title?: string;
  authors?: Array<{ name: string; file_as?: string }>;
  series?: string | null;
  series_index?: number | null;
  language?: string | null;
  isbn?: string | null;
  publisher?: string | null;
  published_date?: string | null;
  description?: string | null;
  tags?: string[];
}

/** Position dans l'EPUB : `cfi` est exact, `href` et `progression` (dans ce fichier) servent de repli. */
export interface WebLocator {
  href: string;
  progression: number;
  cfi: string;
  /** Même endroit, dit autrement pour la liseuse. */
  device?: DeviceAnchor | null;
}

/** Repère que KOReader sait retrouver. Contrat : `docs/COMPANION.md`, « Resuming an EPUB ». */
export interface DeviceAnchor {
  /** Position de KOReader ; `null` si la conversion n'est pas certaine. */
  xpointer: string | null;
  /** Début de la page, tel qu'il est dans le livre. */
  text: string;
  /** Numéro du fichier dans le fil de lecture, à partir de 1, et part de ce fichier. */
  fragment: number;
  fragment_progress: number;
}

/** Position dans une bande dessinée ; `page` commence à 1. */
export interface ComicLocator {
  page: number;
  pages: number;
}

export interface ReadingPosition {
  /** De 0 à 1, dans tout le livre. */
  percentage: number;
  locator: WebLocator;
}

/** Dernières positions connues ; `updated_at` est un epoch en secondes. */
export interface ReadingState {
  web: (ReadingPosition & { updated_at: number }) | null;
  /** `progress` : position de KOReader ; `text` : début de la page, s'il l'a envoyé. */
  device: (BookProgress & { progress: string; text: string | null }) | null;
}

export interface ComicState {
  web: { percentage: number; locator: ComicLocator; updated_at: number } | null;
  /** `page` : numéro donné par la liseuse, dans son propre compte ; `null` s'il est illisible. */
  device: (BookProgress & { page: number | null }) | null;
}

export type EnrichSource = 'openlibrary' | 'googlebooks';

export interface EnrichValues {
  title: string;
  authors: Author[];
  series: string;
  series_index: number;
  language: string;
  isbn: string;
  publisher: string;
  published_date: string;
  description: string;
}

export type EnrichField = keyof EnrichValues;

/** Valeur proposée pour un champ ; `confidence` va de 0 à 100. */
export type EnrichProposal = {
  [Field in EnrichField]: { field: Field; value: EnrichValues[Field]; source: EnrichSource; confidence: number };
}[EnrichField];

export interface EnrichCover {
  source: EnrichSource;
  confidence: number;
}

export interface EnrichSourceStatus {
  source: EnrichSource;
  state: 'ok' | 'empty' | 'unavailable' | 'not_configured';
  reason: 'timeout' | 'quota' | 'refused' | 'invalid' | 'error' | null;
  match: 'isbn' | 'title_author' | 'title' | null;
  /** Date (SQL, UTC) de la réponse utilisée. */
  fetched_at: string | null;
  cached: boolean;
}

export interface EnrichResult {
  proposals: EnrichProposal[];
  /** La meilleure d'abord ; vide si le livre a déjà une couverture. */
  covers: EnrichCover[];
  sources: EnrichSourceStatus[];
}

/** Sauvegarde des réglages d'une liseuse. `koreader_version` et `files` viennent de la liseuse. */
export interface DeviceBackup extends DeviceSource {
  id: number;
  koreader_version: string;
  /** Epoch en secondes. */
  created_at: number;
  /** En octets. */
  size: number;
  /** Noms des fichiers de réglages, sans leur contenu. */
  files: string[];
  label: string | null;
  /** Épinglée : jamais effacée par la rotation. */
  pinned: boolean;
}

export type BackupSchedule = 'off' | 'daily' | 'weekly';

export interface ServerBackupSettings {
  schedule: BackupSchedule;
  /** Copies automatiques conservées. */
  keep: number;
  /** `false` : sans les fichiers des livres. */
  books: boolean;
}

export interface ServerBackupCopy {
  name: string;
  size: number;
  /** Epoch en secondes. */
  created_at: number;
  books: boolean;
}

export interface ServerBackupOverview {
  settings: ServerBackupSettings;
  running: boolean;
  copies: ServerBackupCopy[];
  last_success_at: number | null;
  failure: { code: 'space' | 'folder' | 'failed'; at: number } | null;
  folder: { path: string; same_volume: boolean; free: number };
  /** Tailles avant compression, en octets. */
  size: { full: number; without_books: number };
}

/** Dernier inventaire d'une liseuse, compté en fichiers. */
export interface DeviceInventory extends DeviceSource {
  id: number;
  /** Epoch en secondes. */
  received_at: number;
  matched: number;
  unknown: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly existingBookId: number | null;

  constructor(status: number, message: string, existingBookId: number | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.existingBookId = existingBookId;
  }
}

interface ErrorPayload {
  error?: unknown;
  existing_book_id?: unknown;
}

function parseError(status: number, body: string): ApiError {
  let message = t('error.http', { status });
  let existingBookId: number | null = null;
  try {
    const data = JSON.parse(body) as ErrorPayload;
    if (typeof data.error === 'string' && data.error.trim() !== '') {
      message = data.error;
    }
    if (typeof data.existing_book_id === 'number') {
      existingBookId = data.existing_book_id;
    }
  } catch {
    if (status === 413) {
      // Sans texte du serveur, le refus vient d'un proxy placé devant lui, dont la limite n'est pas connue.
      message = t('error.tooLargeForProxy');
    } else if (status >= 500) {
      message = t('error.server');
    }
  }
  return new ApiError(status, message, existingBookId);
}

/** Annonce la langue affichée, pour que le serveur traduise ses erreurs ; le compte l'emporte s'il en a choisi une. */
function languageHeader(): { 'Accept-Language': string } {
  return { 'Accept-Language': getLanguage() };
}

function highlightQuery({ book, q }: HighlightFilter): URLSearchParams {
  const query = new URLSearchParams();
  if (book) query.set('book', String(book));
  if (q) query.set('q', q);
  return query;
}

async function requestBlob(url: string, signal?: AbortSignal): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'same-origin', headers: languageHeader(), ...(signal ? { signal } : {}) });
    if (response.ok) return await response.blob();
  } catch {
    throw new ApiError(0, t('error.network'));
  }
  throw parseError(response.status, await response.text());
}

let isReachable = true;
const reachabilityListeners = new Set<() => void>();

function setReachable(value: boolean): void {
  if (value === isReachable) return;
  isReachable = value;
  reachabilityListeners.forEach((listener) => listener());
}

/** Faux depuis qu'une requête est restée sans réponse ; vrai à la suivante qui en a une. */
export const isServerReachable = (): boolean => isReachable;

export function subscribeToServer(listener: () => void): () => void {
  reachabilityListeners.add(listener);
  return () => reachabilityListeners.delete(listener);
}

async function requestJson<T>(url: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      ...init,
      headers: { ...init.headers, ...languageHeader() },
    });
    setReachable(true);
  } catch {
    setReachable(false);
    throw new ApiError(0, t('error.network'));
  }
  if (!response.ok) {
    throw parseError(response.status, await response.text());
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export const api = {
  me(): Promise<UserSession> {
    return requestJson<UserSession>('/api/auth/me');
  },

  login(username: string, password: string): Promise<UserSession> {
    return requestJson<UserSession>('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  },

  logout(): Promise<void> {
    return requestJson<void>('/api/auth/logout', { method: 'POST' });
  },

  /** Change les réglages donnés, et eux seuls. */
  updateAccount(settings: Partial<AccountSettings>): Promise<Partial<AccountSettings>> {
    return requestJson<Partial<AccountSettings>>('/api/auth/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
  },

  generateSyncKey(password: string): Promise<{ sync_key: string }> {
    return requestJson<{ sync_key: string }>('/api/auth/sync-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
  },

  changePassword(current: string, next: string): Promise<void> {
    return requestJson<void>('/api/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current, next }),
    });
  },

  listAccounts(): Promise<Account[]> {
    return requestJson<Account[]>('/api/users');
  },

  createAccount(username: string, role: Role): Promise<AccountWithPassword> {
    return requestJson<AccountWithPassword>('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, role }),
    });
  },

  resetAccountPassword(id: number): Promise<AccountWithPassword> {
    return requestJson<AccountWithPassword>(`/api/users/${id}/reset-password`, { method: 'POST' });
  },

  updateAccountRole(id: number, role: Role): Promise<Account> {
    return requestJson<Account>(`/api/users/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    });
  },

  deleteAccount(id: number, books: BookDisposal): Promise<void> {
    return requestJson<void>(`/api/users/${id}?books=${books}`, { method: 'DELETE' });
  },

  listProviderTokens(): Promise<ProviderToken[]> {
    return requestJson<ProviderToken[]>('/api/provider-tokens');
  },

  createProviderToken(name: string): Promise<ProviderToken & { token: string }> {
    return requestJson<ProviderToken & { token: string }>('/api/provider-tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  },

  revokeProviderToken(id: number): Promise<void> {
    return requestJson<void>(`/api/provider-tokens/${id}`, { method: 'DELETE' });
  },

  /** `code` tel que saisi : le serveur ignore la casse, les espaces et les tirets. */
  findPairing(code: string): Promise<PendingPairing> {
    return requestJson<PendingPairing>('/api/device-pairings/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
  },

  /** La liseuse reçoit son accès quelques secondes plus tard : il apparaît alors dans `listDeviceAccesses`. */
  confirmPairing(code: string): Promise<Pick<PendingPairing, 'name' | 'model'>> {
    return requestJson<Pick<PendingPairing, 'name' | 'model'>>('/api/device-pairings/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
  },

  listDeviceAccesses(): Promise<DeviceAccess[]> {
    return requestJson<DeviceAccess[]>('/api/device-tokens');
  },

  /** Le nom choisi ici l'emporte sur celui que la liseuse envoie. */
  renameDevice(deviceId: string, name: string): Promise<void> {
    return requestJson<void>(`/api/devices/${encodeURIComponent(deviceId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  },

  /** Révoque son accès, retire ses envois en attente et son inventaire ; garde ses sauvegardes et les statistiques. */
  forgetDevice(deviceId: string): Promise<void> {
    return requestJson<void>(`/api/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
  },

  revokeDeviceAccess(id: number): Promise<void> {
    return requestJson<void>(`/api/device-tokens/${id}`, { method: 'DELETE' });
  },

  listFonts(): Promise<DeviceFont[]> {
    return requestJson<DeviceFont[]>('/api/fonts');
  },

  /** `already_present` : fichier identique à une police du compte. */
  uploadFont(file: File): Promise<DeviceFont & { already_present: boolean }> {
    const form = new FormData();
    form.append('file', file);
    return requestJson<DeviceFont & { already_present: boolean }>('/api/fonts', { method: 'POST', body: form });
  },

  deleteFont(id: number): Promise<void> {
    return requestJson<void>(`/api/fonts/${id}`, { method: 'DELETE' });
  },

  /** `enabled` : modules autorisés sur ce serveur. */
  listModules(): Promise<{ enabled: boolean; modules: ServerModule[] }> {
    return requestJson<{ enabled: boolean; modules: ServerModule[] }>('/api/modules');
  },

  /** Installe un module, ou met à jour celui qui a le même identifiant. */
  installModule(file: File, password: string): Promise<ServerModule & { previous_version: string | null }> {
    const form = new FormData();
    form.append('password', password);
    form.append('file', file);
    return requestJson<ServerModule & { previous_version: string | null }>('/api/modules', { method: 'POST', body: form });
  },

  updateModule(id: string, change: ModuleChange): Promise<ServerModule> {
    return requestJson<ServerModule>(`/api/modules/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    });
  },

  uninstallModule(id: string): Promise<void> {
    return requestJson<void>(`/api/modules/${id}`, { method: 'DELETE' });
  },

  /** Le plus récent d'abord. */
  listModuleLog(id: string): Promise<ModuleLogEntry[]> {
    return requestJson<ModuleLogEntry[]>(`/api/modules/${id}/log`);
  },

  listBooks(params: BookListParams = {}): Promise<BookListResponse> {
    const query = new URLSearchParams();
    if (params.page !== undefined) query.set('page', String(params.page));
    if (params.perPage !== undefined) query.set('perPage', String(params.perPage));
    if (params.status) query.set('status', params.status);
    if (params.series) query.set('series', params.series);
    if (params.tag) query.set('tag', params.tag);
    if (params.shelf_id !== undefined) query.set('shelf_id', String(params.shelf_id));
    if (params.q && params.q.trim() !== '') query.set('q', params.q.trim());
    if (params.share) query.set('share', params.share);
    if (params.device) query.set('device', params.device);
    if (params.format) query.set('format', params.format);
    if (params.rating) query.set('rating', String(params.rating));
    if (params.sort) query.set('sort', params.sort);
    const suffix = query.toString();
    return requestJson<BookListResponse>(suffix ? `/api/books?${suffix}` : '/api/books');
  },

  listTags(): Promise<TagSummary[]> {
    return requestJson<TagSummary[]>('/api/books/tags');
  },

  getBulkEdit(): Promise<{ edit: BulkEdit | null }> {
    return requestJson<{ edit: BulkEdit | null }>('/api/bulk-edit');
  },

  startBulkEdit(ids: number[], changes: BulkChanges): Promise<{ edit: BulkEdit | null }> {
    return requestJson<{ edit: BulkEdit | null }>('/api/bulk-edit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, changes }),
    });
  },

  /** Reprend où elle en était ; terminée, réessaie les livres en échec. */
  resumeBulkEdit(): Promise<{ edit: BulkEdit | null }> {
    return requestJson<{ edit: BulkEdit | null }>('/api/bulk-edit/resume', { method: 'POST' });
  },

  stopBulkEdit(): Promise<{ edit: BulkEdit | null }> {
    return requestJson<{ edit: BulkEdit | null }>('/api/bulk-edit/stop', { method: 'POST' });
  },

  /** Oublie la correction, ou son bilan ; les livres déjà corrigés le restent. */
  forgetBulkEdit(): Promise<void> {
    return requestJson<void>('/api/bulk-edit', { method: 'DELETE' });
  },

  listSeries(): Promise<SeriesSummary[]> {
    return requestJson<SeriesSummary[]>('/api/series');
  },

  /** Ignore les tomes qui manquent aujourd'hui, ou les annonce de nouveau. */
  ignoreSeriesGaps(series: string, ignored: boolean): Promise<void> {
    return requestJson<void>('/api/series/gaps', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ series, ignored }),
    });
  },

  updateReview(id: number, change: { rating?: number | null; review?: string | null }): Promise<Pick<BookDetail, 'rating' | 'review'>> {
    return requestJson<Pick<BookDetail, 'rating' | 'review'>>(`/api/books/${id}/review`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    });
  },

  listDuplicates(): Promise<DuplicateGroup[]> {
    return requestJson<DuplicateGroup[]>('/api/duplicates');
  },

  countDuplicates(): Promise<{ count: number }> {
    return requestJson<{ count: number }>('/api/duplicates/count');
  },

  /** Réunit `remove` dans `keep`, et les met à la corbeille. */
  mergeDuplicates(keep: number, remove: readonly number[]): Promise<Book> {
    return requestJson<Book>('/api/duplicates/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keep, remove }),
    });
  },

  /** Ces livres sont différents : ils ne seront plus rapprochés. */
  dismissDuplicates(books: readonly number[]): Promise<void> {
    return requestJson<void>('/api/duplicates/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ books }),
    });
  },

  getBook(id: number): Promise<BookDetail> {
    return requestJson<BookDetail>(`/api/books/${id}`);
  },

  /** `fetch` ne donne pas l'avancement d'un envoi, d'où `XMLHttpRequest`. `onProgress` reçoit une part de 0 à 1. */
  uploadBook(file: File, onProgress: (fraction: number) => void): Promise<Book & Pick<BookDetail, 'probable_duplicate'>> {
    const form = new FormData();
    form.append('file', file);
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('POST', '/api/books');
      request.setRequestHeader('Accept-Language', getLanguage());
      request.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
      };
      request.onerror = () => reject(new ApiError(0, t('error.network')));
      request.onload = () => {
        if (request.status < 200 || request.status >= 300) {
          reject(parseError(request.status, request.responseText));
          return;
        }
        try {
          resolve(JSON.parse(request.responseText) as Book & Pick<BookDetail, 'probable_duplicate'>);
        } catch {
          reject(new ApiError(request.status, t('error.unreadableResponse')));
        }
      };
      request.send(form);
    });
  },

  updateBook(id: number, patch: BookPatch): Promise<Book> {
    return requestJson<Book>(`/api/books/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  /** Cherche de quoi compléter la fiche, sans la modifier. `refresh` ignore les réponses gardées par le serveur. */
  enrichBook(id: number, refresh: boolean): Promise<EnrichResult> {
    return requestJson<EnrichResult>(`/api/books/${id}/enrich`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh }),
    });
  },

  enrichCoverUrl(id: number, source: EnrichSource): string {
    return `/api/books/${id}/enrich/cover?source=${source}`;
  },

  applyEnrichCover(id: number, source: EnrichSource): Promise<void> {
    return requestJson<void>(`/api/books/${id}/enrich/cover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source }),
    });
  },

  bookFile(id: number): Promise<Blob> {
    return requestBlob(`/api/books/${id}/file`);
  },

  async comicPageCount(id: number): Promise<number> {
    return (await requestJson<{ count: number }>(`/api/books/${id}/pages`)).count;
  },

  comicPage(id: number, page: number, signal: AbortSignal): Promise<Blob> {
    return requestBlob(`/api/books/${id}/pages/${page}`, signal);
  },

  comicState(id: number): Promise<ComicState> {
    return requestJson<ComicState>(`/api/books/${id}/progress`);
  },

  readingState(id: number): Promise<ReadingState> {
    return requestJson<ReadingState>(`/api/books/${id}/progress`);
  },

  /** `keepalive` : la requête survit à la fermeture de la page. `age` : secondes écoulées depuis que la position a été prise. */
  saveReadingPosition(id: number, position: ReadingPosition | { locator: ComicLocator }, keepalive: boolean, age: number): Promise<{ updated_at: number }> {
    return requestJson<{ updated_at: number }>(`/api/books/${id}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(age > 0 ? { ...position, age } : position),
      keepalive,
    });
  },

  updateBookStatus(id: number, status: BookStatus): Promise<Book> {
    return requestJson<Book>(`/api/books/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  },

  /** `devices` : liseuses visées ; `null`, toutes. `undo` : le dernier choix du compte ne change pas. */
  updateBookSync(
    id: number,
    enabled: boolean,
    devices: readonly number[] | null = null,
    undo = false,
  ): Promise<Book & Pick<ListedBook, 'send_targets'>> {
    return requestJson<Book & Pick<ListedBook, 'send_targets'>>(`/api/books/${id}/sync`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled, ...(devices && { devices }), ...(undo && { undo }) }),
    });
  },

  listShareAccounts(): Promise<ShareAccount[]> {
    return requestJson<ShareAccount[]>('/api/share-accounts');
  },

  async getBookShare(id: number): Promise<Share> {
    const { shared, users } = await requestJson<{ shared: boolean; users: number[] }>(`/api/books/${id}/share`);
    return shared && users.length === 0 ? 'all' : users;
  },

  updateBookSharing(id: number, share: Share): Promise<Book> {
    return requestJson<Book>(`/api/books/${id}/share`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(share !== 'all' && share.length > 0 ? { users: share } : { shared: share === 'all' }),
    });
  },

  deleteBook(id: number): Promise<void> {
    return requestJson<void>(`/api/books/${id}`, { method: 'DELETE' });
  },

  restoreBook(id: number): Promise<Book> {
    return requestJson<Book>(`/api/books/${id}/restore`, { method: 'POST' });
  },

  listShelves(): Promise<ShelfSummary[]> {
    return requestJson<ShelfSummary[]>('/api/shelves');
  },

  createShelf(name: string, rule: ShelfRule | null = null): Promise<ShelfSummary> {
    return requestJson<ShelfSummary>('/api/shelves', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, rule }),
    });
  },

  updateShelf(id: number, patch: { name?: string; position?: number; rule?: ShelfRule }): Promise<ShelfSummary> {
    return requestJson<ShelfSummary>(`/api/shelves/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
  },

  deleteShelf(id: number): Promise<void> {
    return requestJson<void>(`/api/shelves/${id}`, { method: 'DELETE' });
  },

  addBookToShelf(shelfId: number, bookId: number): Promise<void> {
    return requestJson<void>(`/api/shelves/${shelfId}/books`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ book_id: bookId }),
    });
  },

  removeBookFromShelf(shelfId: number, bookId: number): Promise<void> {
    return requestJson<void>(`/api/shelves/${shelfId}/books/${bookId}`, {
      method: 'DELETE',
    });
  },

  reorderShelfBooks(shelfId: number, bookIds: number[]): Promise<void> {
    return requestJson<void>(`/api/shelves/${shelfId}/order`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ book_ids: bookIds }),
    });
  },

  listTrash(): Promise<TrashBook[]> {
    return requestJson<TrashBook[]>('/api/trash');
  },

  purgeTrashBook(id: number): Promise<void> {
    return requestJson<void>(`/api/trash/${id}`, { method: 'DELETE' });
  },

  purgeExpiredTrash(): Promise<{ purged: number }> {
    return requestJson<{ purged: number }>('/api/trash/purge', { method: 'POST' });
  },

  /** La plus récente d'abord. */
  listBackups(): Promise<DeviceBackup[]> {
    return requestJson<DeviceBackup[]>('/api/backups');
  },

  updateBackup(id: number, change: Partial<Pick<DeviceBackup, 'pinned'> & { label: string }>): Promise<Pick<DeviceBackup, 'label' | 'pinned'>> {
    return requestJson<Pick<DeviceBackup, 'label' | 'pinned'>>(`/api/backups/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    });
  },

  /** `pinned` : la personne sait que la sauvegarde est épinglée ; sinon le serveur refuse d'en supprimer une. */
  deleteBackup(id: number, pinned: boolean): Promise<void> {
    return requestJson<void>(`/api/backups/${id}${pinned ? '?pinned=true' : ''}`, { method: 'DELETE' });
  },

  listMetadataProposals(): Promise<MetadataProposalGroup[]> {
    return requestJson<MetadataProposalGroup[]>('/api/metadata-proposals');
  },

  countMetadataProposals(): Promise<{ count: number }> {
    return requestJson<{ count: number }>('/api/metadata-proposals/count');
  },

  /** `ids` : propositions d'un même livre. */
  answerMetadataProposals(action: 'accept' | 'ignore', ids: readonly number[]): Promise<void> {
    return requestJson<void>(`/api/metadata-proposals/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
  },

  getLibraryMarking(): Promise<LibraryMarking> {
    return requestJson<LibraryMarking>('/api/library-marking');
  },

  /** Lance le marquage, ou le reprend. */
  startLibraryMarking(): Promise<LibraryMarking> {
    return requestJson<LibraryMarking>('/api/library-marking/start', { method: 'POST' });
  },

  /** Répond une fois le livre en cours terminé. */
  stopLibraryMarking(): Promise<LibraryMarking> {
    return requestJson<LibraryMarking>('/api/library-marking/stop', { method: 'POST' });
  },

  getServerBackups(): Promise<ServerBackupOverview> {
    return requestJson<ServerBackupOverview>('/api/server-backups');
  },

  configureServerBackups(settings: ServerBackupSettings): Promise<ServerBackupSettings> {
    return requestJson<ServerBackupSettings>('/api/server-backups/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
  },

  /** Adresse à usage unique d'une nouvelle sauvegarde (`books`) ou d'une copie automatique (`name`). */
  prepareServerBackup(password: string, download: { books: boolean } | { name: string }): Promise<{ url: string }> {
    return requestJson<{ url: string }>('/api/server-backups/tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, ...download }),
    });
  },

  deleteServerBackup(name: string): Promise<void> {
    return requestJson<void>(`/api/server-backups/copies/${encodeURIComponent(name)}`, { method: 'DELETE' });
  },

  /** La plus récemment vue d'abord. */
  listInventories(): Promise<DeviceInventory[]> {
    return requestJson<DeviceInventory[]>('/api/inventories');
  },

  forgetInventory(id: number): Promise<void> {
    return requestJson<void>(`/api/inventories/${id}`, { method: 'DELETE' });
  },

  listHighlights({ offset, limit, ...filter }: HighlightFilter & { offset?: number; limit?: number }): Promise<HighlightList> {
    const query = highlightQuery(filter);
    if (offset) query.set('offset', String(offset));
    if (limit !== undefined) query.set('limit', String(limit));
    return requestJson<HighlightList>(`/api/annotations?${query.toString()}`);
  },

  /** Surlignages d'un livre, dans l'ordre du texte. */
  async bookHighlights(book: number): Promise<PlacedHighlight[]> {
    return (await requestJson<{ items: PlacedHighlight[] }>(`/api/books/${book}/highlights`)).items;
  },

  addHighlight(book: number, highlight: NewHighlight): Promise<PlacedHighlight> {
    return requestJson<PlacedHighlight>(`/api/books/${book}/highlights`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(highlight),
    });
  },

  async updateHighlight(book: number, id: string, values: { note?: string | null; color?: string }): Promise<PlacedHighlight[]> {
    const url = `/api/books/${book}/highlights/${encodeURIComponent(id)}`;
    return (
      await requestJson<{ items: PlacedHighlight[] }>(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) })
    ).items;
  },

  async deleteHighlight(book: number, id: string): Promise<PlacedHighlight[]> {
    return (await requestJson<{ items: PlacedHighlight[] }>(`/api/books/${book}/highlights/${encodeURIComponent(id)}`, { method: 'DELETE' })).items;
  },

  /** Fichier Markdown des citations affichées. */
  highlightsExportUrl(filter: HighlightFilter): string {
    return `/api/annotations/export?${highlightQuery(filter).toString()}`;
  },

  /** À défaut d'année, la plus récente qui ait des lectures. */
  getStatistics(year?: number): Promise<Statistics> {
    return requestJson<Statistics>(year === undefined ? '/api/statistics' : `/api/statistics?year=${year}`);
  },

  /** `null` : plus d'objectif. */
  setReadingGoal(year: number, books: number | null): Promise<void> {
    return requestJson<void>('/api/statistics/goal', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ year, books }),
    });
  },

  coverUrl(book: Pick<Book, 'id' | 'updated_at'>): string {
    return `/api/books/${book.id}/cover?v=${encodeURIComponent(book.updated_at)}`;
  },
};

export function formatError(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message.trim() !== '') return error.message;
  return t('error.unexpected');
}
