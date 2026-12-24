import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';

interface Listed {
  device_id: string | null;
  name: string | null;
  model: string | null;
}

describe('Identification des liseuses', () => {
  let context: TestContext;
  const MODEL = 'InkPad 4';
  const identity = (letter: string, name: string) => ({ device_id: letter.repeat(32), name, model: MODEL });

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
  });

  afterEach(async () => {
    await context.close();
  });

  async function call(method: string, url: string, json?: unknown, user = ADMIN_USER, password = ADMIN_PASSWORD) {
    const response = await fetch(`${context.baseUrl}${url}`, {
      method,
      headers: {
        authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
        'content-type': 'application/json',
        'x-forwarded-proto': 'https',
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  }

  const backup = (extra: object = {}, user?: string, password?: string) =>
    call('POST', '/device/backups', { format: 1, device: MODEL, koreader_version: '2026.07', files: { 'settings.reader.lua': { a: 1 } }, ...extra }, user, password);
  const list = async (user?: string, password?: string) => (await call('GET', '/device/backups', undefined, user, password)).body as Listed[];
  const count = async (id: string) => (await list()).filter((entry) => entry.device_id === id).length;

  it('compte les sauvegardes par liseuse et renomme sans doublon', async () => {
    for (let i = 0; i < 11; i += 1) expect((await backup(identity('a', 'Salon'))).status).toBe(201);
    await backup(identity('b', 'Chambre'));
    expect(await count('a'.repeat(32))).toBe(10);
    expect(await count('b'.repeat(32))).toBe(1);

    await backup(identity('a', 'Bureau'));
    const names = new Set((await list()).filter((entry) => entry.device_id === 'a'.repeat(32)).map((entry) => entry.name));
    expect([...names]).toEqual(['Bureau']);
  });

  it('rattache l’ancien à la première liseuse identifiée du modèle seulement', async () => {
    await backup();
    expect((await list())[0]).toMatchObject({ device_id: null, name: null, model: null });
    await backup(identity('a', 'Salon'));
    expect(await count('a'.repeat(32))).toBe(2);
    await backup();
    await backup(identity('b', 'Chambre'));
    expect(await count('b'.repeat(32))).toBe(1);
  });

  it('cloisonne un même identifiant entre deux comptes', async () => {
    await backup(identity('a', 'À moi'));
    await backup(identity('a', 'À elle'), MEMBER_USER, MEMBER_PASSWORD);
    expect((await list()).map((entry) => entry.name)).toEqual(['À moi']);
    expect((await list(MEMBER_USER, MEMBER_PASSWORD)).map((entry) => entry.name)).toEqual(['À elle']);
  });

  it('garde un inventaire par liseuse et refuse une identité incomplète', async () => {
    const send = (letter: string) =>
      call('PUT', '/device/inventory', { format: 1, device: MODEL, books: [], ...identity(letter, letter) });
    expect((await send('a')).status).toBe(200);
    expect((await send('b')).status).toBe(200);
    expect(context.db.prepare('SELECT COUNT(*) AS n FROM device_inventories').get()).toEqual({ n: 2 });
    expect((await backup({ device_id: 'c'.repeat(32) })).status).toBe(400);
    expect((await backup({ ...identity('c', 'x'.repeat(41)) })).status).toBe(400);
  });
});
