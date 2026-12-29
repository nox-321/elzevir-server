/*
 * Lecture hors ligne : posé seulement quand un premier livre est gardé, retiré avec le dernier ou à la déconnexion. Dans l'application
 * installée, il reste en place : c'est aussi lui qui reçoit les fichiers qu'une autre application partage.
 *
 * Le réseau passe toujours d'abord. Les livres gardés sont écrits par la page (`books.ts`) ; ici, on ne fait que les relire quand le
 * serveur ne répond pas. `__VERSION__` et `__ASSETS__` sont remplacés à la construction (`vite.config.ts`).
 */
const SHELL = 'elzevir-shell-__VERSION__';
const BOOKS = 'elzevir-books';
/** Fichiers partagés, en attente de confirmation. La page les lit, voir `install/shared.ts`. */
const SHARED = 'elzevir-shared';
/** Action de `share_target` dans le manifeste, et écran de confirmation. */
const SHARE = '/share';
/** Plus gros fichier accepté par le serveur ; au-delà, seuls son nom et sa taille sont gardés. */
const MAX_SHARED = 300 * 1024 * 1024;
const SHARED_MS = 60 * 60 * 1000;
const ASSETS = __ASSETS__;
/** Page du lecteur, la même pour tous les livres. */
const READER = '/books/0/read';
/** Au-delà, un réseau trop lent vaut une absence de réseau. */
const PATIENCE_MS = 5_000;

const KEPT = /^\/api\/books\/\d+(\/(file|cover|progress|highlights|pages(\/\d+)?))?$/;
const PAGE = /^\/api\/books\/\d+\/pages(\/\d+)?$/;
const FILE = /^\/api\/books\/\d+\/file$/;
/** Adresses qui ne sont pas des écrans de l'application. */
const NOT_A_SCREEN = /^\/(api|opds|device|syncs|users|provider|healthcheck)(\/|$)/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(['/', READER, ...ASSETS].map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith('elzevir-shell-') && name !== SHELL).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (origin !== self.location.origin) return;
  // N'importe quel site peut envoyer un formulaire ici : on ne fait que mettre de côté, et montrer l'écran de confirmation.
  if (request.method === 'POST' && pathname === SHARE && request.mode === 'navigate' && request.destination === 'document') event.respondWith(receive(request));
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate') {
    if (!NOT_A_SCREEN.test(pathname)) event.respondWith(screen(request, pathname));
  } else if (KEPT.test(pathname)) event.respondWith(kept(request, pathname));
  else if (ASSETS.includes(pathname)) event.respondWith(asset(request, pathname));
});

/** Un proxy placé devant un serveur arrêté répond quand même. */
const isDown = ({ status }) => status === 502 || status === 503 || status === 504;

/** Réponse du réseau, ou `fallback` s'il est absent, trop lent, ou que le serveur est arrêté. */
async function networkFirst(load, fallback) {
  let timer;
  const answer = load().catch(() => null);
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), PATIENCE_MS);
  });
  const response = await Promise.race([answer, late]);
  clearTimeout(timer);
  if (response && !isDown(response)) return response;
  return (await fallback()) ?? response ?? (await answer) ?? Response.error();
}

function screen(request, pathname) {
  const isReader = /^\/books\/\d+\/read\/?$/.test(pathname);
  return networkFirst(() => fetch(request), () => (isReader ? readerPage() : caches.match('/', { cacheName: SHELL })));
}

/** Page du lecteur, avec la politique de sécurité que le serveur lui a donnée ; seul le `nonce`, qui ne sert qu'une fois, est neuf. */
async function readerPage() {
  const stored = await caches.match(READER, { cacheName: SHELL });
  const used = /'nonce-([^']+)'/.exec(stored?.headers.get('Content-Security-Policy') ?? '')?.[1];
  if (!used) return null;
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const headers = new Headers(stored.headers);
  headers.set('Content-Security-Policy', headers.get('Content-Security-Policy').replaceAll(used, nonce));
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  return new Response((await stored.text()).replaceAll(used, nonce), { headers });
}

/** Met de côté les fichiers partagés, sans rien envoyer au serveur, puis ouvre l'écran qui demande de confirmer. */
async function receive(request) {
  const id = `${Date.now()}-${crypto.randomUUID()}`;
  const kept = [];
  let problem = 'lost';
  try {
    const files = (await request.formData()).getAll('books').filter((file) => typeof file !== 'string');
    const cache = await caches.open(SHARED);
    for (const { url } of await cache.keys()) {
      if (Date.now() - Number.parseInt(new URL(url).pathname.split('/')[2], 10) > SHARED_MS) await cache.delete(url);
    }
    problem = 'full';
    for (const [i, file] of files.entries()) {
      const headers = { 'Content-Type': file.type || 'application/octet-stream', 'X-Name': encodeURIComponent(file.name.toWellFormed?.() ?? file.name), 'X-Size': String(file.size) };
      kept.push(`${SHARE}/${id}/${i}`);
      await cache.put(kept[i], new Response(file.size > MAX_SHARED ? null : file, { headers }));
    }
    if (files.length > 0) return Response.redirect(`${self.location.origin}${SHARE}?id=${id}`, 303);
    problem = 'lost';
  } catch {
    // Envoi illisible, ou plus de place : un partage incomplet ne sert à rien.
    for (const url of kept) await caches.open(SHARED).then((cache) => cache.delete(url)).catch(() => undefined);
  }
  return Response.redirect(`${self.location.origin}${SHARE}?problem=${problem}`, 303);
}

async function asset(request, pathname) {
  return (await caches.match(pathname, { cacheName: SHELL })) ?? fetch(request);
}

async function kept(request, pathname) {
  // Le module qui garde le livre demande lui-même si sa copie est à jour.
  if (request.headers.has('If-None-Match') || request.headers.has('X-Elzevir-Keep')) return fetch(request);
  const copy = await caches.match(request.url, { cacheName: BOOKS, ignoreVary: true });
  if (!copy) return fetch(request);
  // Les pages d'une bande dessinée ne changent jamais.
  if (PAGE.test(pathname)) return copy;
  const etag = FILE.test(pathname) ? copy.headers.get('ETag') : null;
  return networkFirst(
    async () => {
      if (etag === null) return fetch(request);
      const response = await fetch(request.url, { credentials: 'same-origin', cache: 'no-store', headers: { 'If-None-Match': etag, 'Cache-Control': 'max-age=0' }, signal: request.signal });
      return response.status === 304 ? copy : response;
    },
    () => copy,
  );
}
