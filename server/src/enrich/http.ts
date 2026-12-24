import { sniffImageExtension, type CoverExtension } from '../epub/cover.js';
import type { FailureReason } from './types.js';

export type Fetch = typeof fetch;

/** Échec d'une source. Le message ne reprend ni l'adresse ni les en-têtes : il peut être journalisé. */
export class SourceError extends Error {
  constructor(
    readonly reason: FailureReason,
    message: string,
  ) {
    super(message);
    this.name = 'SourceError';
  }
}

const MAX_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_COVER_DOWNLOAD_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const USER_AGENT = 'Elzevir';

async function request(fetchFn: Fetch, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  try {
    return await fetchFn(url, { headers: { 'User-Agent': USER_AGENT, ...headers }, redirect: 'manual', signal });
  } catch {
    if (signal.aborted) throw new SourceError('timeout', 'délai dépassé');
    throw new SourceError('error', 'connexion impossible');
  }
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** Lit le corps en s'arrêtant dès que `max` octets sont dépassés, quelle que soit la taille annoncée. */
async function readBody(response: Response, max: number, signal: AbortSignal): Promise<Buffer> {
  if (Number(response.headers.get('content-length') ?? 0) > max) {
    await discard(response);
    throw new SourceError('invalid', 'réponse trop volumineuse');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body ?? []) {
      size += (chunk as Uint8Array).length;
      // Quitter la boucle annule le flux.
      if (size > max) throw new SourceError('invalid', 'réponse trop volumineuse');
      chunks.push(chunk as Uint8Array);
    }
  } catch (error) {
    if (error instanceof SourceError) throw error;
    if (signal.aborted) throw new SourceError('timeout', 'délai dépassé');
    throw new SourceError('error', 'connexion interrompue');
  }
  return Buffer.concat(chunks);
}

function statusError(status: number): SourceError {
  if (status === 429) return new SourceError('quota', `réponse HTTP ${status}`);
  if (status === 400 || status === 401 || status === 403) return new SourceError('refused', `réponse HTTP ${status}`);
  return new SourceError('error', `réponse HTTP ${status}`);
}

async function readJson(fetchFn: Fetch, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const response = await request(fetchFn, url, { Accept: 'application/json', ...headers }, signal);
  if (response.status !== 200) {
    await discard(response);
    throw statusError(response.status);
  }
  const body = await readBody(response, MAX_JSON_BYTES, signal);
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new SourceError('invalid', 'réponse illisible');
  }
}

/** GET JSON sans suivre de redirection. Une coupure ou une erreur passagère est retentée une fois, dans le même délai. */
export async function fetchJson(fetchFn: Fetch, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  try {
    return await readJson(fetchFn, url, headers, signal);
  } catch (error) {
    if (!(error instanceof SourceError) || error.reason !== 'error' || signal.aborted) throw error;
    return readJson(fetchFn, url, headers, signal);
  }
}

/** Adresse sur laquelle une couverture peut être lue ; `isFirst` distingue l'adresse de départ des redirections. */
export type CoverUrlCheck = (url: URL, isFirst: boolean) => boolean;

export interface DownloadedCover {
  data: Buffer;
  extension: CoverExtension;
}

/** Télécharge une image : chaque adresse, redirections comprises, passe par `isAllowed` avant d'être appelée. */
export async function fetchCover(fetchFn: Fetch, address: string, isAllowed: CoverUrlCheck, signal: AbortSignal): Promise<DownloadedCover> {
  let target = address;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!URL.canParse(target) || !isAllowed(new URL(target), hop === 0)) throw new SourceError('refused', 'adresse de couverture refusée');
    const response = await request(fetchFn, target, { Accept: 'image/*' }, signal);
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await discard(response);
      target = URL.canParse(location, target) ? new URL(location, target).href : '';
      continue;
    }
    if (response.status !== 200) {
      await discard(response);
      throw statusError(response.status);
    }
    if (!/^image\//i.test(response.headers.get('content-type') ?? '')) {
      await discard(response);
      throw new SourceError('invalid', 'la réponse n\'est pas une image');
    }
    const data = await readBody(response, MAX_COVER_DOWNLOAD_BYTES, signal);
    const extension = sniffImageExtension(data);
    if (extension === null) throw new SourceError('invalid', 'format d\'image non reconnu');
    return { data, extension };
  }
  throw new SourceError('error', 'trop de redirections');
}
