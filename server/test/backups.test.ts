import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AttemptLimiter } from '../src/auth/bruteforce.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';

const doc = (device = 'InkPad 4', files: unknown = { 'settings/gestures': { a: 1 } }) => ({
  format: 1,
  device,
  koreader_version: 'v2026.07.1',
  files,
});

describe('sauvegardes des réglages de la liseuse', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext({ OPDS_ALLOW_HTTP: 'true' });
  });

  afterAll(async () => {
    await context.close();
  });

  const auth = (user = MEMBER_USER, password = MEMBER_PASSWORD) => ({
    authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
  });
  const admin = () => auth(ADMIN_USER, ADMIN_PASSWORD);
  const call = (path = '', init: RequestInit = {}) => fetch(`${context.baseUrl}/device/backups${path}`, init);
  const send = (body: unknown, headers: Record<string, string> = auth()) =>
    call('', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const list = async (headers = auth()) => (await (await call('', { headers })).json()) as Array<{ id: number; device: string }>;

  it('exige les identifiants avant de lire le corps', async () => {
    expect((await call()).status).toBe(401);
    expect((await send('{', {})).status).toBe(401);
  });

  it('enregistre, rend à l’identique et cloisonne', async () => {
    const created = await send(doc());
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const own = await call(`/${id}`, { headers: auth() });
    expect(own.headers.get('cache-control')).toBe('no-store');
    expect(await own.json()).toEqual(doc());
    expect((await call(`/${id}`, { headers: admin() })).status).toBe(404);
    expect(await list(admin())).toEqual([]);
  });

  it('refuse les documents mal formés, trop gros ou d’un autre type', async () => {
    let deep: unknown = 1;
    for (let level = 0; level < 40; level += 1) deep = { deep };
    for (const bad of [
      doc('InkPad 4', {}),
      doc('InkPad 4', { '../etc/passwd': {} }),
      doc('InkPad 4', { '/abs': {} }),
      doc('InkPad 4', { a: 'print(1)' }),
      doc('InkPad 4', { a: deep }),
      { ...doc(), code: 'x' },
      { ...doc(), format: 2 },
      '{',
    ]) {
      expect((await send(bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    expect((await send(doc(), { ...auth(), 'content-type': 'text/plain' })).status).toBe(415);
    expect((await send(doc('InkPad 4', { a: { b: 'x'.repeat(1_100_000) } }))).status).toBe(413);
  });

  it('garde les dix dernières par appareil, sans toucher aux autres comptes', async () => {
    await send(doc('InkPad 4'), admin());
    for (let index = 0; index < 11; index += 1) await send(doc('Autre'));
    const mine = await list();
    expect(mine.filter((backup) => backup.device === 'Autre')).toHaveLength(10);
    expect(mine.filter((backup) => backup.device === 'InkPad 4')).toHaveLength(1);
    expect(mine[0]!.id).toBeGreaterThan(mine[1]!.id);
    expect(await list(admin())).toHaveLength(1);
  });

  it('limite le nombre d’envois sans bloquer la lecture', async () => {
    let last = await send(doc('Autre'));
    for (let index = 0; index < 30 && last.status !== 429; index += 1) last = await send(doc('Autre'));
    expect(last.status).toBe(429);
    expect(last.headers.get('retry-after')).not.toBeNull();
    expect((await call('', { headers: auth() })).status).toBe(200);
  });
});

describe('sauvegardes sans HTTPS', () => {
  it('sont refusées', async () => {
    const context = await createTestContext();
    expect((await fetch(`${context.baseUrl}/device/backups`)).status).toBe(403);
    await context.close();
  });
});

describe('vue web des sauvegardes', () => {
  it('liste les noms de fichiers sans aucune valeur, au propriétaire seulement', async () => {
    const context = await createTestContext({ OPDS_ALLOW_HTTP: 'true' });
    const basic = `Basic ${Buffer.from(`${MEMBER_USER}:${MEMBER_PASSWORD}`).toString('base64')}`;
    await fetch(`${context.baseUrl}/device/backups`, {
      method: 'POST',
      headers: { authorization: basic, 'content-type': 'application/json' },
      body: JSON.stringify(doc('InkPad 4', { 'settings/gestures': { temoin: 'valeur-temoin' } })),
    });
    const member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);

    const mine = await member.request('GET', '/api/backups');
    expect(mine.body).toMatchObject([{ device: 'InkPad 4', files: ['settings/gestures'] }]);
    expect(JSON.stringify(mine.body)).not.toContain('valeur-temoin');
    expect((await admin.request('GET', '/api/backups')).body).toEqual([]);
    expect((await fetch(`${context.baseUrl}/api/backups`, { headers: { authorization: basic } })).status).toBe(401);
    await context.close();
  });

  it('dit l’ancienneté et nomme les réglages', async () => {
    const load = (file: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/${file}.ts`, import.meta.url))).href);
    const { formatElapsed } = await load('format');
    const { backupFileLabel, backupDeviceLabel, groupBackupsByDevice } = await load('backups');
    const now = new Date(2026, 11, 23, 12, 0);
    const ago = (seconds: number) => formatElapsed(now.getTime() / 1000 - seconds, now).replace(/\u00a0/g, ' ');
    expect([ago(-60), ago(300), ago(86_400), ago(2 * 86_400)]).toEqual(['à l’instant', 'il y a 5 minutes', 'hier', 'il y a 2 jours']);
    expect(backupFileLabel('settings/gestures')).toBe('Gestes');
    expect(backupFileLabel('constructor')).toBe('Autres réglages (constructor)');
    expect(backupDeviceLabel(' \u200b ')).toBe('Liseuse sans nom');
    const entry = (id: number, device: string) => ({ id, device });
    const groups = groupBackupsByDevice([entry(3, '__proto__'), entry(2, 'B'), entry(1, '__proto__')]);
    expect(groups.map((group: { device: string }) => group.device)).toEqual(['__proto__', 'B']);
  });
});

describe('gestion des sauvegardes depuis le site', () => {
  let context: TestContext;
  let member: ApiClient;
  let admin: ApiClient;
  const basic = (user: string, password: string) => `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

  beforeEach(async () => {
    context = await createTestContext({ OPDS_ALLOW_HTTP: 'true' }, { backupLimiter: new AttemptLimiter(1000) });
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
  });

  afterEach(async () => {
    await context.close();
  });

  const device = (path = '', init: RequestInit = {}) =>
    fetch(`${context.baseUrl}/device/backups${path}`, { ...init, headers: { authorization: basic(MEMBER_USER, MEMBER_PASSWORD), 'content-type': 'application/json' } });
  const send = async (name = 'InkPad 4') => ((await (await device('', { method: 'POST', body: JSON.stringify(doc(name)) })).json()) as { id: number }).id;
  const list = async () => (await member.request('GET', '/api/backups')).body as Array<{ id: number; label: string | null; pinned: boolean }>;
  const change = (id: number, json: unknown, client = member) => client.request('PATCH', `/api/backups/${id}`, { json });

  it('nomme, épingle, et le montre à la liseuse', async () => {
    const id = await send();
    expect((await change(id, { label: '  Avant   voyage ' })).body).toMatchObject({ id, label: 'Avant   voyage', pinned: false });
    expect((await change(id, { pinned: true })).body).toMatchObject({ label: 'Avant   voyage', pinned: true });
    expect(await (await device()).json()).toMatchObject([{ id, device: 'InkPad 4', label: 'Avant   voyage', pinned: true }]);
    expect((await change(id, { label: '' })).body).toMatchObject({ label: null, pinned: true });
    for (const bad of [{}, { label: 'x'.repeat(41) }, { label: 'a\nb' }, { label: 'a\u202eb' }, { pinned: 1 }, { content: 'x' }]) {
      expect((await change(id, bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('une épinglée échappe à la rotation et ne compte pas dans ses limites', async () => {
    const pinned = await send();
    await change(pinned, { pinned: true });
    for (let index = 0; index < 11; index += 1) await send();
    const mine = await list();
    expect(mine).toHaveLength(11);
    expect(mine.at(-1)).toMatchObject({ id: pinned, pinned: true });
    // 50 par compte, épinglées en plus.
    for (let index = 0; index < 50; index += 1) await send(`Liseuse ${index}`);
    expect(await list()).toHaveLength(51);
    // Désépinglée, elle est la plus ancienne : la suivante la remplace.
    await change(pinned, { pinned: false });
    await send('Liseuse 0');
    expect((await list()).some(({ id }) => id === pinned)).toBe(false);
  });

  it('au plus dix épinglées', async () => {
    const ids: number[] = [];
    for (let index = 0; index < 11; index += 1) ids.push(await send(`Liseuse ${index}`));
    for (const id of ids.slice(0, 10)) expect((await change(id, { pinned: true })).status).toBe(200);
    const refused = await change(ids[10]!, { pinned: true, label: 'Non' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: expect.stringContaining('10') });
    expect((await list())[0]).toMatchObject({ label: null, pinned: false });
    // Renommer ou réépingler une épinglée reste possible.
    expect((await change(ids[0]!, { pinned: true, label: 'Oui' })).status).toBe(200);
  });

  it('supprime, une épinglée seulement si c’est confirmé, sans réattribuer l’identifiant', async () => {
    const id = await send();
    await change(id, { pinned: true });
    expect((await member.request('DELETE', `/api/backups/${id}`)).status).toBe(409);
    expect(await list()).toHaveLength(1);
    expect((await member.request('DELETE', `/api/backups/${id}?pinned=true`)).status).toBe(204);
    expect((await member.request('DELETE', `/api/backups/${id}?pinned=true`)).status).toBe(404);
    const next = await send();
    expect(next).toBeGreaterThan(id);
    expect((await member.request('DELETE', `/api/backups/${next}`)).status).toBe(204);
  });

  it('télécharge le document tel quel, sous un nom sûr', async () => {
    const id = await send('../É "x"\r\n;');
    const response = await fetch(`${context.baseUrl}/api/backups/${id}/file`, { headers: { cookie: member.cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="elzevir-e-x-\d{4}-\d\d-\d\d\.json"$/);
    expect(await response.text()).toBe(JSON.stringify(doc('../É "x"\r\n;')));
  });

  it('chacun chez soi, administrateur compris', async () => {
    const id = await send();
    expect((await admin.request('GET', `/api/backups/${id}/file`)).status).toBe(404);
    expect((await change(id, { label: 'x' }, admin)).status).toBe(404);
    expect((await admin.request('DELETE', `/api/backups/${id}?pinned=true`)).status).toBe(404);
    const headers = { authorization: basic(MEMBER_USER, MEMBER_PASSWORD) };
    expect((await fetch(`${context.baseUrl}/api/backups/${id}/file`, { headers })).status).toBe(401);
    expect((await fetch(`${context.baseUrl}/api/backups/${id}`, { method: 'DELETE', headers })).status).toBe(401);
    for (const bad of ['0', '1e3', 'x']) expect((await member.request('GET', `/api/backups/${bad}/file`)).status).toBe(404);
    expect(await list()).toMatchObject([{ id, label: null }]);
  });
});
