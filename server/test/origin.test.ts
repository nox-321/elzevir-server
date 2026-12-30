import { afterEach, describe, expect, it } from 'vitest';
import { request } from 'node:http';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, createTestContext, type TestContext } from './helpers/context.js';

let context: TestContext;
let cookie: string;

async function start(trustProxy: '0' | '1'): Promise<void> {
  context = await createTestContext({ TRUST_PROXY: trustProxy });
  const client = new ApiClient(context.baseUrl);
  await client.login(ADMIN_USER, ADMIN_PASSWORD);
  cookie = client.cookie;
}
afterEach(() => context.close());

/** `fetch` ne laisse pas choisir `Host`. */
function send(headers: Record<string, string>, method = 'DELETE', path = '/api/trash'): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const sent = request(context.baseUrl + path, { method, headers: { cookie, ...headers } }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => (body += chunk.toString()));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });
    sent.on('error', reject);
    sent.end();
  });
}
const refused = async (headers: Record<string, string>) => (await send(headers)).status === 403;

describe('écritures venues d’un autre site', () => {
  it('compare l’origine à l’adresse du serveur, sans proxy', async () => {
    await start('0');
    const host = 'nas.local:3000';
    expect(await refused({ host, origin: 'http://nas.local:3000' })).toBe(false);
    expect(await refused({ host: 'nas.local:80', origin: 'http://NAS.local' })).toBe(false);
    expect(await refused({ host: '[fd00::1]:3000', origin: 'http://[fd00::1]:3000' })).toBe(false);
    expect(await refused({ host })).toBe(false); // ni navigateur, ni site
    for (const origin of ['https://ailleurs.example', 'http://nas.local', 'http://nas.local:8080', 'http://a.nas.local:3000', 'null', 'chrome-extension://abc', 'illisible']) {
      expect([origin, await refused({ host, origin })]).toEqual([origin, true]);
    }
    // Sans proxy, personne ne garantit ces en-têtes.
    expect(await refused({ host, origin: 'https://ailleurs.example', 'x-forwarded-host': 'ailleurs.example' })).toBe(true);
    expect(await refused({ host: 'nas.local', origin: 'http://nas.local:8080' })).toBe(true);
  });

  it('reconnaît le site derrière un proxy, qu’il transmette ou non Host', async () => {
    await start('1');
    const https = { 'x-forwarded-proto': 'https' };
    const origin = 'https://livres.example';
    expect(await refused({ ...https, host: 'livres.example', origin })).toBe(false);
    expect(await refused({ ...https, host: 'livres.example:443', origin })).toBe(false);
    expect(await refused({ ...https, host: 'elzevir:3000', 'x-forwarded-host': 'livres.example', origin })).toBe(false);
    expect(await refused({ ...https, host: 'elzevir:3000', 'x-forwarded-host': 'livres.example, interne', origin })).toBe(false);
    expect(await refused({ ...https, host: 'livres.example', origin: 'https://livres.example:8443' })).toBe(false); // `$host` de nginx
    expect(await refused({ ...https, host: 'livres.example:8443', origin: 'https://livres.example:9443' })).toBe(true);
    expect(await refused({ ...https, host: 'livres.example', origin: 'https://autre.example' })).toBe(true);
    expect(await refused({ ...https, host: 'livres.example', origin: 'http://livres.example' })).toBe(true);
    expect(await refused({ ...https, host: 'elzevir:3000', origin })).toBe(true);
    // Le navigateur le dit lui-même : l'adresse n'a plus à être comparée.
    expect(await refused({ ...https, host: 'elzevir:3000', origin, 'sec-fetch-site': 'same-origin' })).toBe(false);
    for (const site of ['same-site', 'cross-site']) {
      expect(await refused({ ...https, host: 'livres.example', origin: 'https://autre.example', 'sec-fetch-site': site })).toBe(true);
      expect(await refused({ ...https, host: 'livres.example', 'sec-fetch-site': site })).toBe(true);
    }
  });

  it('ne touche ni aux lectures, ni aux routes des liseuses ; couvre la connexion et les modules', async () => {
    await start('1');
    const foreign = { origin: 'https://ailleurs.example', 'sec-fetch-site': 'cross-site' };
    for (const method of ['GET', 'HEAD']) expect((await send(foreign, method, '/api/books')).status).toBe(200);
    expect((await send({ ...foreign, 'x-forwarded-proto': 'https' }, 'PUT', '/syncs/progress')).status).toBe(401);
    for (const path of ['/api/auth/login', '/api/auth/logout', '/api/modules/x/runtime/y', '/api/books']) {
      const response = await send(foreign, 'POST', path);
      expect([path, response.status, response.body.includes('autre site')]).toEqual([path, 403, true]);
    }
  });
});

describe('HSTS', () => {
  it('n’est envoyé qu’en HTTPS, sans les sous-domaines', async () => {
    await start('1');
    const secure = await send({ 'x-forwarded-proto': 'https' }, 'GET', '/api/health');
    expect(secure.headers['strict-transport-security']).toBe('max-age=15552000');
    expect((await send({}, 'GET', '/api/health')).headers['strict-transport-security']).toBeUndefined();
    await context.close();
    await start('0');
    expect((await send({ 'x-forwarded-proto': 'https' }, 'GET', '/api/health')).headers['strict-transport-security']).toBeUndefined();
  });
});
