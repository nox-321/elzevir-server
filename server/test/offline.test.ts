import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readerPolicy, withNonce } from '../src/reader-page.js';

const file = (name: string) => new URL(`../../web/src/offline/${name}`, import.meta.url);
const ORIGIN = 'https://elzevir.test';

describe('positions en attente', () => {
  let module: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  beforeAll(async () => {
    module = await import(pathToFileURL(fileURLToPath(file('positions.ts'))).href);
  });

  it('restent au compte qui les a prises, et ne s’oublient qu’une fois envoyées', () => {
    const saved = new Map<string, string>();
    const store = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key) };
    const pending = new module.PendingPositions(store);
    const [first, second] = [{ position: { page: 1 }, read_at: 1_000 }, { position: { page: 2 }, read_at: 2_000 }];
    pending.set(1, 7, first);
    pending.set(1, 7, second);
    pending.remove(1, 7, first);
    expect(new module.PendingPositions(store).get(1, 7)).toEqual(second);
    expect([pending.get(2, 7), pending.books(2)]).toEqual([null, []]);
    pending.clear(1);
    expect(pending.books(1)).toEqual([7]);
    pending.remove(1, 7, second);
    expect(saved.size).toBe(0);
    pending.set(1, 7, first);
    pending.clear(2);
    expect(saved.size).toBe(0);
    saved.set('elzevir.offline.positions', '{abîmé');
    expect(pending.get(1, 7)).toBeNull();
  });

  it('se datent en secondes écoulées, et remplacent la position connue du serveur', () => {
    expect([module.ageOf({ read_at: 1_000 }, 5_000), module.ageOf({ read_at: 9_000 }, 5_000), module.ageOf({ read_at: 0 }, 3_600_500)]).toEqual([0, 0, 3_600]);
    const state = { web: { percentage: 0.1, updated_at: 5 }, device: null };
    expect(module.withPending(state, null)).toBe(state);
    expect(module.withPending(state, { position: { percentage: 0.4 }, read_at: 90_500 })).toEqual({ web: { percentage: 0.4, updated_at: 90 }, device: null });
  });
});

describe('Service Worker', () => {
  type Handler = (event: object) => void;
  const handlers: Record<string, Handler> = {};
  const caches_ = new Map<string, Map<string, Response>>();
  let network: (request: Request) => Promise<Response>;
  let asked: string[];

  beforeEach(() => {
    caches_.clear();
    asked = [];
    const html = withNonce('<html><script src="/assets/a.js"></script></html>', 'ancien');
    caches_.set('elzevir-shell-v1', new Map([
      ['/', new Response('application')],
      ['/books/0/read', new Response(html, { headers: { 'Content-Security-Policy': readerPolicy('ancien') } })],
      ['/assets/a.js', new Response('code')],
    ]));
    caches_.set('elzevir-books', new Map([
      ['/api/books/5', new Response('fiche')],
      ['/api/books/5/file', new Response('livre', { headers: { ETag: '"x"' } })],
      ['/api/books/6/pages/2', new Response('page')],
    ]));
    const source = readFileSync(file('worker.js'), 'utf8').replace("shell-__VERSION__'", "shell-v1'").replace('= __ASSETS__;', '= ["/assets/a.js"];').replace('PATIENCE_MS = 5_000', 'PATIENCE_MS = 50');
    const fetch_ = (input: Request | string, init?: RequestInit) => {
      const request = typeof input === 'string' ? new Request(new URL(input, ORIGIN), init) : input;
      asked.push(new URL(request.url).pathname);
      return network(request);
    };
    runInContext(source, createContext({
      self: { location: { origin: ORIGIN }, addEventListener: (type: string, handler: Handler) => void (handlers[type] = handler) },
      caches: { match: async (key: string, { cacheName }: { cacheName: string }) => caches_.get(cacheName)?.get(new URL(key, ORIGIN).pathname)?.clone() },
      fetch: fetch_, URL, Response, Request, Headers, setTimeout, clearTimeout, crypto, btoa, Uint8Array, String,
    }));
  });

  /** `null` : le Service Worker laisse faire le navigateur. */
  async function get(path: string, { mode, method = 'GET', headers = {} }: { mode?: string; method?: string; headers?: Record<string, string> } = {}): Promise<Response | null> {
    const request = new Request(new URL(path, ORIGIN), { method, headers });
    if (mode) Object.defineProperty(request, 'mode', { value: mode });
    let answer: Promise<Response> | null = null;
    handlers['fetch']!({ request, respondWith: (response: Promise<Response>) => (answer = response) });
    return answer;
  }
  const down = () => Promise.reject(new TypeError('réseau'));
  const body = async (path: string, options?: Parameters<typeof get>[1]) => (await get(path, options))?.text();

  it('en ligne, le serveur répond toujours, refus compris', async () => {
    network = async () => new Response('refus', { status: 401 });
    for (const path of ['/api/books/5', '/api/books/5/file']) expect((await get(path))?.status).toBe(401);
    expect((await get('/', { mode: 'navigate' }))?.status).toBe(401);
    network = async (request) => (request.headers.get('if-none-match') === '"x"' ? new Response(null, { status: 304 }) : new Response('neuf'));
    expect(await body('/api/books/5/file')).toBe('livre');
  });

  it.each([
    ['sans réseau', down],
    ['réseau sans fin', () => new Promise<Response>(() => undefined)],
    ['serveur arrêté derrière un proxy', async () => new Response('', { status: 502 })],
  ])('%s : application, lecteur et livres gardés', async (_, answer) => {
    network = answer;
    expect(await body('/settings', { mode: 'navigate' })).toBe('application');
    expect(await body('/api/books/5')).toBe('fiche');
    expect(await body('/api/books/5/file')).toBe('livre');
    const pages = await Promise.all([1, 2].map(() => get('/books/5/read', { mode: 'navigate' })));
    const policies = pages.map((page) => page!.headers.get('content-security-policy')!);
    const nonces = policies.map((policy) => /'nonce-([^']+)'/.exec(policy)![1]!);
    // Même politique que le serveur, au nonce près, neuf à chaque fois.
    expect(policies).toEqual(nonces.map(readerPolicy));
    expect(new Set([...nonces, 'ancien']).size).toBe(3);
    expect(await pages[0]!.text()).toContain(`nonce="${nonces[0]}"`);
  });

  it('ne touche ni aux autres routes, ni aux écritures, ni à ce que la page demande pour garder un livre', async () => {
    network = down;
    for (const path of ['/api/auth/me', '/api/books', '/api/annotations', '/opds/recent', '/device/info', '/api/books/5/share']) expect(await get(path), path).toBeNull();
    expect(await get('/api/books/5/file', { mode: 'navigate' })).toBeNull();
    expect(await get('/api/books/5/progress', { method: 'PUT' })).toBeNull();
    await expect(get('/api/books/5', { headers: { 'X-Elzevir-Keep': '1' } })).rejects.toThrow();
    await expect(get('/api/books/9')).rejects.toThrow();
  });

  it('page d’une bande dessinée gardée : jamais redemandée ; code de l’application : pris ici', async () => {
    network = async () => new Response('réseau');
    expect([await body('/api/books/6/pages/2'), await body('/assets/a.js')]).toEqual(['page', 'code']);
    expect(asked).toEqual([]);
  });
});
