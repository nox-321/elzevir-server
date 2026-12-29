import { SHARE_PATH } from '../routes';

/** Où le Service Worker (`offline/worker.js`) range ce qu'une autre application partage. Rien n'est envoyé au serveur avant confirmation. */
const CACHE = 'elzevir-shared';
/** Un partage oublié s'efface au bout d'une heure. Même durée dans le Service Worker. */
const KEPT_MS = 60 * 60 * 1000;

export interface SharedFile {
  /** Adresse dans le cache. */
  key: string;
  file: File;
  /** Taille annoncée : un fichier trop gros n'a pas été gardé. */
  size: number;
}

const EXTENSIONS: Record<string, string> = {
  'application/epub+zip': '.epub',
  'application/vnd.comicbook+zip': '.cbz',
  'application/x-cbz': '.cbz',
};

/** Certaines applications partagent un livre sans son extension : son type la donne. */
export function sharedName(name: string, type: string): string {
  const extension = EXTENSIONS[type.split(';')[0]!.trim().toLowerCase()];
  return extension === undefined || /\.(epub|cbz|cbr)$/i.test(name) ? name : `${name}${extension}`;
}

/** Un partage porte sa date : `<millisecondes>-<aléa>`. */
export const isShareId = (id: string): boolean => /^\d{13}-[0-9a-f-]{36}$/.test(id);

export const isExpired = (id: string, now: number): boolean => !isShareId(id) || now - Number(id.slice(0, 13)) > KEPT_MS;

const hasShares = async (): Promise<boolean> => 'caches' in window && (await caches.has(CACHE));

export async function readShare(id: string): Promise<SharedFile[]> {
  if (isExpired(id, Date.now()) || !(await hasShares())) return [];
  const cache = await caches.open(CACHE);
  const files: SharedFile[] = [];
  for (const request of await cache.keys()) {
    if (!new URL(request.url).pathname.startsWith(`${SHARE_PATH}/${id}/`)) continue;
    const response = await cache.match(request);
    if (!response) continue;
    const type = response.headers.get('Content-Type') ?? '';
    const name = sharedName(decodeURIComponent(response.headers.get('X-Name') ?? ''), type);
    files.push({ key: request.url, file: new File([await response.blob()], name, { type }), size: Number(response.headers.get('X-Size')) });
  }
  return files;
}

export async function forgetSharedFile(key: string): Promise<void> {
  if (await hasShares()) await (await caches.open(CACHE)).delete(key);
}

export async function forgetShare(id: string): Promise<void> {
  if (!(await hasShares())) return;
  const cache = await caches.open(CACHE);
  for (const { url } of await cache.keys()) if (new URL(url).pathname.startsWith(`${SHARE_PATH}/${id}/`)) await cache.delete(url);
}

export async function forgetOldShares(): Promise<void> {
  if (!(await hasShares())) return;
  const cache = await caches.open(CACHE);
  for (const { url } of await cache.keys()) if (isExpired(new URL(url).pathname.split('/')[2] ?? '', Date.now())) await cache.delete(url);
}
