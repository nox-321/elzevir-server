import { ApiError, api, formatError, type Book, type ComicLocator, type ReadingPosition } from '../api';
import { getLanguage, t } from '../i18n/language';
import { formatAuthors } from '../format';
import { isInstalledHere } from '../install/installed';
import { ageOf, PendingPositions, type Pending } from './positions';

/** Livre gardé sur cet appareil. Son contenu est dans le cache `CACHE`, sous les adresses mêmes du serveur. */
export interface KeptBook {
  id: number;
  title: string;
  authors: string;
  format: Book['format'];
  cover: string | null;
  /** Octets gardés. */
  size: number;
  /** Faux tant que tout n'est pas arrivé : il se reprend. */
  ready: boolean;
}

interface Index {
  account: number;
  books: KeptBook[];
}

export type OfflineEvent = { kind: 'ready'; title: string } | { kind: 'error'; message: string } | { kind: 'signed-out' };

const INDEX_KEY = 'elzevir.offline';
const CACHE = 'elzevir-books';
/** Fichiers partagés par une autre application, voir `install/shared.ts`. Ils survivent à une session expirée, pas à une déconnexion. */
const SHARED_CACHE = 'elzevir-shared';
/** Attente au plus avant de renoncer à envoyer les positions, quand on ouvre un livre ou qu'on se déconnecte. */
const SYNC_PATIENCE_MS = 4_000;

/** Les navigateurs réservent les Service Workers aux adresses HTTPS (et à `localhost`). */
export const canKeep = 'serviceWorker' in navigator && 'caches' in window;

const positions = new PendingPositions(window.localStorage);
const downloads = new Map<number, { controller: AbortController; fraction: number }>();
const listeners = new Set<() => void>();
let announce: (event: OfflineEvent) => void = () => undefined;
let index: Index | null = readIndex();
let snapshot: OfflineState = { books: index?.books ?? [], downloads: new Map() };

export interface OfflineState {
  books: readonly KeptBook[];
  /** Téléchargements en cours : part déjà faite, de 0 à 1. */
  downloads: ReadonlyMap<number, number>;
}

function readIndex(): Index | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(INDEX_KEY) ?? 'null') as Index | null;
    return saved && typeof saved.account === 'number' && Array.isArray(saved.books) ? saved : null;
  } catch {
    return null;
  }
}

function emit(): void {
  snapshot = { books: index?.books ?? [], downloads: new Map([...downloads].map(([id, { fraction }]) => [id, fraction])) };
  listeners.forEach((listener) => listener());
}

function writeIndex(next: Index | null): void {
  index = next;
  try {
    if (next) window.localStorage.setItem(INDEX_KEY, JSON.stringify(next));
    else window.localStorage.removeItem(INDEX_KEY);
  } catch {
    // localStorage indisponible : rien ne survivra à cette page.
  }
  emit();
}

/** Relit l'index : un autre onglet a pu le changer. */
function writeBook(id: number, book: KeptBook | null): void {
  index = readIndex();
  if (!index) return;
  const books = book === null ? index.books.filter((other) => other.id !== id) : index.books.some((other) => other.id === id) ? index.books.map((other) => (other.id === id ? book : other)) : [...index.books, book];
  writeIndex({ ...index, books });
}

window.addEventListener('storage', ({ key }) => {
  if (key !== INDEX_KEY && key !== null) return;
  index = readIndex();
  if (!index) for (const { controller } of downloads.values()) controller.abort();
  emit();
});

export const getOffline = (): OfflineState => snapshot;

export function subscribeToOffline(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reçoit ce qui se passe en arrière-plan : livre gardé, échec, session expirée. */
export function onOfflineEvent(listener: (event: OfflineEvent) => void): () => void {
  announce = listener;
  return () => {
    announce = () => undefined;
  };
}

export const accountOnDevice = (): number | null => index?.account ?? null;

/** Compte ouvert : ce qu'un autre a laissé ici est effacé. */
export async function openAccount(account: number): Promise<void> {
  if (index?.account === account) return;
  await eraseBooks();
  positions.clear(account);
  writeIndex({ account, books: [] });
}

/** Déconnexion : rien ne reste, partages en attente compris. */
export async function eraseAccount(): Promise<void> {
  await eraseBooks();
  if (canKeep) await caches.delete(SHARED_CACHE);
  positions.clear();
}

/** Session expirée ou fermée ailleurs : les livres s'effacent ; les positions en attente partiront si le même compte revient. */
export const eraseBooks = async (): Promise<void> => {
  for (const { controller } of downloads.values()) controller.abort();
  downloads.clear();
  writeIndex(null);
  if (!canKeep) return;
  await caches.delete(CACHE);
  await removeWorker();
};

async function removeWorker(): Promise<void> {
  // L'application installée en a besoin pour recevoir ce qu'on lui partage, même sans livre gardé ni session.
  if (isInstalledHere()) return;
  // Son cache, le code de l'application, reste : s'il revient avant la fermeture de cette page, il ne se réinstalle pas.
  const registration = await navigator.serviceWorker.getRegistration('/');
  await registration?.unregister();
}

/** Installe de quoi ouvrir l'application et le lecteur sans réseau ; échoue si tout n'a pas pu être gardé. */
async function installWorker(): Promise<void> {
  const registration = await navigator.serviceWorker.register('/sw.js');
  const worker = registration.installing ?? registration.waiting;
  if (registration.active || !worker) return;
  await new Promise<void>((resolve, reject) => {
    const check = (): void => {
      if (worker.state === 'activated') resolve();
      else if (worker.state === 'redundant') reject(new ApiError(0, t('error.network')));
    };
    worker.addEventListener('statechange', check);
    check();
  });
}

/** Application installée : ses partages arrivent au Service Worker. Un échec se rattrape au prochain lancement. */
export function prepareShares(): void {
  if (canKeep) void installWorker().catch(() => undefined);
}

/** Sans lui, `no-store` ajoute `no-cache`, et le serveur renverrait tout le livre. */
const REVALIDATE = { 'Cache-Control': 'max-age=0' };

const urlsOf = (id: number) => `/api/books/${id}`;

/** Copie une réponse du serveur ; rend sa taille. */
async function store(cache: Cache, url: string, signal: AbortSignal): Promise<{ size: number; body: Blob }> {
  const known = await cache.match(url, { ignoreVary: true });
  const etag = known?.headers.get('ETag');
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: { 'Accept-Language': getLanguage(), 'X-Elzevir-Keep': '1', ...(etag ? { 'If-None-Match': etag } : {}), ...REVALIDATE },
  });
  if (response.status === 304 && known) {
    const body = await known.blob();
    return { size: body.size, body };
  }
  if (!response.ok) throw new ApiError(response.status, response.status === 404 ? t('reader.bookNotFound') : t('error.server'));
  const body = await response.blob();
  signal.throwIfAborted();
  const headers = new Headers(response.headers);
  headers.delete('Content-Encoding');
  await cache.put(url, new Response(body, { headers }));
  return { size: body.size, body };
}

type Keepable = Pick<Book, 'id' | 'title' | 'authors' | 'format' | 'has_cover' | 'updated_at'>;

/** Garde un livre, ou met sa copie à jour. */
async function download(book: Keepable, controller: AbortController): Promise<void> {
  const { signal } = controller;
  const base = urlsOf(book.id);
  const cover = book.has_cover ? api.coverUrl(book) : null;
  const kept: KeptBook = { id: book.id, title: book.title, authors: formatAuthors(book.authors), format: book.format, cover, size: 0, ready: false };
  const known = index?.books.find(({ id }) => id === book.id);
  // Une copie complète le reste pendant sa mise à jour.
  if (!known?.ready) writeBook(book.id, kept);
  const cache = await caches.open(CACHE);
  signal.throwIfAborted();
  if (known && known.cover !== cover && known.cover) await cache.delete(known.cover);

  const parts = [base, `${base}/progress`, ...(cover ? [cover] : []), ...(book.format === 'epub' ? [`${base}/highlights`, `${base}/file`] : [`${base}/pages`])];
  const progress = (fraction: number): void => {
    const current = downloads.get(book.id);
    if (!current || current.controller !== controller) return;
    current.fraction = fraction;
    emit();
  };
  let size = 0;
  let pages = 0;
  const hasPages = known?.ready === true && book.format === 'cbz';
  for (const [i, url] of parts.entries()) {
    const copy = await store(cache, url, signal);
    size += copy.size;
    if (url === `${base}/pages`) pages = (JSON.parse(await copy.body.text()) as { count: number }).count;
    if (book.format === 'epub') progress((i + 1) / parts.length);
  }
  if (hasPages) size = known.size;
  for (let page = 1; page <= pages && !hasPages; page += 1) {
    const url = `${base}/pages/${page}`;
    // Une page ne change jamais : celles déjà arrivées ne sont pas redemandées.
    const copy = await cache.match(url, { ignoreVary: true });
    size += copy ? (await copy.blob()).size : (await store(cache, url, signal)).size;
    progress(page / pages);
  }
  signal.throwIfAborted();
  writeBook(book.id, { ...kept, size, ready: true });
}

/** Lance le téléchargement ; le résultat est annoncé (`onOfflineEvent`), sauf celui d'une simple mise à jour. */
export async function keepBook(book: Keepable, isRefresh = false): Promise<void> {
  if (!index || downloads.has(book.id)) return;
  const controller = new AbortController();
  downloads.set(book.id, { controller, fraction: 0 });
  emit();
  try {
    if (!isRefresh) void navigator.storage?.persist?.().catch(() => false);
    await installWorker();
    controller.signal.throwIfAborted();
    await download(book, controller);
    if (!isRefresh) announce({ kind: 'ready', title: book.title });
  } catch (error) {
    if (controller.signal.aborted) return;
    const status = error instanceof ApiError ? error.status : null;
    if (status === 401) announce({ kind: 'signed-out' });
    else if (status === 404) await dropBook(book.id);
    const isFull = error instanceof DOMException && error.name === 'QuotaExceededError';
    // Il n'y a pas la place : ce qui est arrivé ne servirait à rien.
    if (isFull && !index?.books.find(({ id }) => id === book.id)?.ready) await dropBook(book.id);
    if (!isRefresh && status !== 401) {
      const message = isFull ? t('offline.full') : error instanceof ApiError ? formatError(error) : t('error.network');
      announce({ kind: 'error', message: t('offline.failed', { title: book.title, reason: message }) });
    }
  } finally {
    if (downloads.get(book.id)?.controller === controller) downloads.delete(book.id);
    emit();
  }
}

export async function dropBook(id: number): Promise<void> {
  downloads.get(id)?.controller.abort();
  downloads.delete(id);
  writeBook(id, null);
  const cache = await caches.open(CACHE);
  const base = urlsOf(id);
  for (const { url } of await cache.keys()) {
    const { pathname } = new URL(url);
    if (pathname === base || pathname.startsWith(`${base}/`)) await cache.delete(url);
  }
  if (index && index.books.length === 0 && downloads.size === 0) {
    await caches.delete(CACHE);
    await removeWorker();
  }
}

/** Au retour du réseau : envoie les positions, reprend ce qui n'a pas fini d'arriver et met les copies à jour. */
export async function refreshBooks(): Promise<void> {
  await syncPositions();
  if (!canKeep) return;
  for (const { id } of [...(index?.books ?? [])]) {
    try {
      await keepBook(await api.getBook(id), true);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      // Livre supprimé, ou qui n'est plus partagé : la copie part aussi.
      if (error.status === 404) await dropBook(id);
      else return;
    }
  }
}

type Position = ReadingPosition | { locator: ComicLocator };

/** À noter avant l'envoi : la page peut se fermer sans que l'envoi ait abouti. */
export function rememberPosition(book: number, position: Position): void {
  const stored = readIndex();
  if (stored && stored.account === index?.account) positions.set(stored.account, book, { position, read_at: Date.now() });
}

export function pendingPosition(book: number): Pending | null {
  return index && positions.get(index.account, book);
}

/** Envoie une position ; elle n'est oubliée qu'une fois reçue, ou refusée pour de bon. */
export async function sendPosition(book: number, position: Position, keepalive = false): Promise<void> {
  const account = index?.account;
  const pending = account === undefined ? null : positions.get(account, book);
  try {
    const saved = await api.saveReadingPosition(book, position, keepalive, pending ? ageOf(pending, Date.now()) : 0);
    if (account !== undefined && pending) positions.remove(account, book, pending);
    await updateCopy(book, position, saved.updated_at);
  } catch (error) {
    const isRefused = error instanceof ApiError && (error.status === 400 || error.status === 404);
    if (isRefused && account !== undefined && pending) positions.remove(account, book, pending);
    throw error;
  }
}

/** La copie gardée reprend là où l'on vient de lire en ligne. */
async function updateCopy(book: number, position: Position, updatedAt: number): Promise<void> {
  if (!canKeep || !index?.books.some(({ id }) => id === book) || !(await caches.has(CACHE))) return;
  const cache = await caches.open(CACHE);
  const url = `${urlsOf(book)}/progress`;
  const copy = await cache.match(url, { ignoreVary: true });
  if (!copy) return;
  const state = (await copy.json()) as object;
  await cache.put(url, new Response(JSON.stringify({ ...state, web: { ...position, updated_at: updatedAt } }), { headers: { 'Content-Type': 'application/json' } }));
}

/** Envoie les positions en attente de ce compte, sans attendre longtemps un réseau absent. */
export async function syncPositions(): Promise<void> {
  const account = index?.account;
  if (account === undefined) return;
  const send = async (): Promise<void> => {
    for (const book of positions.books(account)) {
      const pending = positions.get(account, book);
      if (!pending) continue;
      try {
        await sendPosition(book, pending.position as Position);
      } catch (error) {
        // Réseau absent ou session expirée : les suivantes échoueraient aussi.
        if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 404)) return;
      }
    }
  };
  if (positions.books(account).length === 0) return;
  await Promise.race([send(), new Promise((resolve) => setTimeout(resolve, SYNC_PATIENCE_MS))]);
}
