import argon2 from 'argon2';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AttemptLimiter } from '../src/auth/bruteforce.js';
import { MAX_PARALLEL_HASHES } from '../src/auth/password.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('essais réservés', () => {
  it('ne vérifie jamais plus d’essais que la limite, même simultanés', async () => {
    const limiter = new AttemptLimiter(10);
    let verified = 0;
    const results = await Promise.all(
      Array.from({ length: 200 }, () =>
        limiter.attempt('a', async () => {
          verified += 1;
          await wait(1);
          return false;
        }),
      ),
    );
    expect(verified).toBe(10);
    expect(results.filter((result) => result === false)).toHaveLength(10);
    expect(results.filter((result) => typeof result === 'number' && result > 0)).toHaveLength(190);
  });

  it('fait attendre les essais valides au lieu de les refuser, et les rend tous', async () => {
    const limiter = new AttemptLimiter(10);
    for (let i = 0; i < 9; i += 1) limiter.recordFailure('a');
    let running = 0;
    let most = 0;
    const attempt = () =>
      limiter.attempt('a', async () => {
        most = Math.max(most, (running += 1));
        await wait(1);
        running -= 1;
        return true;
      });
    expect(await Promise.all(Array.from({ length: 50 }, attempt))).toEqual(Array.from({ length: 50 }, () => true));
    expect(most).toBe(1); // une seule place restait
    expect(limiter.retryAfterSeconds('a')).toBe(0);
  });

  it('rend l’essai si la vérification échoue pour une autre raison', async () => {
    const limiter = new AttemptLimiter(1);
    await expect(limiter.attempt('a', () => Promise.reject(new Error('base fermée')))).rejects.toThrow('base fermée');
    expect(await limiter.attempt('a', async () => true)).toBe(true);
  });
});

describe('mots de passe essayés en parallèle', () => {
  let context: TestContext;
  let client: ApiClient;
  let network = 0;

  beforeAll(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    client = new ApiClient(context.baseUrl);
    await client.login(ADMIN_USER, ADMIN_PASSWORD);
  });
  afterAll(() => context.close());
  afterEach(() => vi.restoreAllMocks());

  const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const newAddress = () => `198.51.100.${(network += 1)}`;
  async function send(path: string, address: string, init: { json?: unknown; headers?: Record<string, string> } = {}): Promise<number> {
    const response = await fetch(context.baseUrl + path, {
      method: init.json === undefined ? 'GET' : 'POST',
      headers: {
        'x-forwarded-for': address,
        'x-forwarded-proto': 'https',
        ...(init.json !== undefined && { 'content-type': 'application/json' }),
        ...init.headers,
      },
      ...(init.json !== undefined && { body: JSON.stringify(init.json) }),
    });
    await response.arrayBuffer();
    return response.status;
  }
  const tally = (statuses: number[]) => Object.fromEntries([...new Set(statuses)].sort().map((status) => [status, statuses.filter((other) => other === status).length]));
  const together = async (count: number, one: (i: number) => Promise<number>) => tally(await Promise.all(Array.from({ length: count }, (_, i) => one(i))));

  it.each([
    ['connexion', 401, (address: string) => send('/api/auth/login', address, { json: { username: ADMIN_USER, password: 'faux' } })],
    ['connexion, compte inconnu', 401, (address: string) => send('/api/auth/login', address, { json: { username: 'personne', password: 'faux' } })],
    ['catalogue', 401, (address: string) => send('/opds/', address, { headers: { authorization: basic(ADMIN_USER, 'faux') } })],
    ['liseuse', 401, (address: string) => send('/device/info', address, { headers: { authorization: basic(ADMIN_USER, 'faux') } })],
    ['mot de passe redemandé', 403, (address: string) => send('/api/auth/sync-key', address, { json: { password: 'faux' }, headers: { cookie: client.cookie } })],
    ['changement de mot de passe', 403, (address: string) => send('/api/auth/password', address, { json: { current: 'faux', next: 'x' }, headers: { cookie: client.cookie } })],
  ])('%s : dix essais au plus, peu de calculs à la fois', async (_name, refused, one) => {
    let running = 0;
    let most = 0;
    let calls = 0;
    const verify = argon2.verify;
    vi.spyOn(argon2, 'verify').mockImplementation(async (...args) => {
      calls += 1;
      most = Math.max(most, (running += 1));
      try {
        return await verify(...args);
      } finally {
        running -= 1;
      }
    });
    const address = newAddress();
    expect(await together(40, () => one(address))).toEqual({ [refused]: 10, 429: 30 });
    expect(calls).toBe(10);
    expect(most).toBeLessThanOrEqual(MAX_PARALLEL_HASHES);
  });

  it('une liseuse qui envoie 60 requêtes valides à la fois passe, même après des échecs', async () => {
    const address = newAddress();
    const valid = () => send('/device/info', address, { headers: { authorization: basic(MEMBER_USER, MEMBER_PASSWORD) } });
    expect(await together(60, valid)).toEqual({ 200: 60 });
    expect(await together(5, () => send('/opds/', address, { headers: { authorization: basic(MEMBER_USER, 'faux') } }))).toEqual({ 401: 5 });
    expect(await together(30, valid)).toEqual({ 200: 30 });
  });

  it('compte une adresse IPv6 par son préfixe /64', async () => {
    const login = (address: string) => send('/api/auth/login', address, { json: { username: ADMIN_USER, password: 'faux' } });
    expect(await together(15, (i) => login(`2001:db8:0:7:${i + 1}::${i}`))).toEqual({ 401: 10, 429: 5 });
    expect(await login('2001:db8:0:8::1')).toBe(401);
    expect(await send('/syncs/progress/x', '2001:db8:0:7::1')).toBe(401); // compteur à part
  });
});
