import { connect } from 'node:net';
import type { Request } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttemptLimiter, networkKey } from '../src/auth/bruteforce.js';
import { SERVER_VERSION } from '../src/lib/version.js';
import { md5String } from '../src/epub/hash.js';
import { clearOpdsRequests, listOpdsRequests } from '../src/opds/request-log.js';
import { DeviceAccessRepo, MAX_DEVICE_TOKENS, MAX_PAIRINGS, normalizeCode } from '../src/repos/device-access.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';

const HTTPS = { 'x-forwarded-proto': 'https' };
const DEVICE = { device_id: '0123456789abcdef0123456789abcdef', name: 'Salon', model: 'InkPad 4' };
const NEW_PASSWORD = 'encore une autre phrase de passe';

interface Started {
  code: string;
  poll_token: string;
  expires_in: number;
  interval: number;
}

const generous = () => ({ starts: new AttemptLimiter(10_000), polls: new AttemptLimiter(10_000), codes: new AttemptLimiter(10_000) });

describe('Association d’une liseuse par code', () => {
  let context: TestContext;
  let member: ApiClient;
  let admin: ApiClient;

  async function setUp(env: Record<string, string> = {}, overrides: Parameters<typeof createTestContext>[1] = {}): Promise<void> {
    context = await createTestContext({ TRUST_PROXY: '1', ...env }, overrides);
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await context.close();
  });

  async function post(path: string, json: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(`${context.baseUrl}/device/pair${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...HTTPS, ...headers },
      body: typeof json === 'string' ? json : JSON.stringify(json),
    });
    return { status: response.status, headers: response.headers, body: (await response.json()) as Record<string, unknown> };
  }

  async function start(device: Partial<typeof DEVICE> = {}): Promise<Started> {
    const { status, headers, body } = await post('', { ...DEVICE, ...device });
    expect(status).toBe(201);
    expect(headers.get('cache-control')).toBe('no-store');
    return body as unknown as Started;
  }

  const poll = (pollToken: string) => post('/poll', { poll_token: pollToken });
  const lookup = (code: string, client = member) => client.request('POST', '/api/device-pairings/lookup', { json: { code } });
  const confirm = (code: string, client = member) => client.request('POST', '/api/device-pairings/confirm', { json: { code } });

  async function pair(device: Partial<typeof DEVICE> = {}, client = member): Promise<string> {
    const { code, poll_token: pollToken } = await start(device);
    expect((await confirm(code, client)).status).toBe(200);
    const { status, body } = await poll(pollToken);
    expect(status).toBe(200);
    return body['token'] as string;
  }

  const basic = (password: string, username = MEMBER_USER) => ({
    authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  });
  async function status(path: string, headers: Record<string, string>, method = 'GET'): Promise<number> {
    return (await fetch(`${context.baseUrl}${path}`, { method, headers: { ...HTTPS, ...headers } })).status;
  }
  const kosync = (key: string, username = MEMBER_USER) => ({ 'x-auth-user': username, 'x-auth-key': key });
  const listed = async (client = member) => (await client.request('GET', '/api/device-tokens')).body as Array<Record<string, unknown>>;

  it('parcours complet : code, confirmation, accès remis une seule fois, valable pour OPDS, /device/ et kosync', async () => {
    await setUp();
    const started = await start();
    expect(started).toEqual({
      code: expect.stringMatching(/^[ACDEFGHJKMNPQRTUVWXY34679]{6}$/),
      poll_token: expect.stringMatching(/^elz_poll_[A-Za-z0-9_-]{43}$/),
      expires_in: 600,
      interval: 5,
    });
    expect(await poll(started.poll_token)).toMatchObject({ status: 202, body: { status: 'pending' } });

    const typed = ` ${started.code.slice(0, 3).toLowerCase()}-${started.code.slice(3)} `;
    const found = await lookup(typed);
    expect(found).toMatchObject({ status: 200, body: { name: 'Salon', model: 'InkPad 4', replaces: false } });
    expect(Object.keys(found.body as object).sort()).toEqual(['expires_in', 'model', 'name', 'replaces']);
    expect((await poll(started.poll_token)).status).toBe(202);
    expect(await confirm(typed)).toMatchObject({ status: 200, body: { name: 'Salon', model: 'InkPad 4' } });
    expect(await listed()).toEqual([]);

    const paired = await poll(started.poll_token);
    expect(paired).toMatchObject({ status: 200, body: { username: MEMBER_USER, token: expect.stringMatching(/^elz_dev_[A-Za-z0-9_-]{43}$/) } });
    expect(paired.headers.get('cache-control')).toBe('no-store');
    const token = paired.body['token'] as string;
    expect(await poll(started.poll_token)).toMatchObject({ status: 410, body: { error: expect.any(String) } });

    for (const path of ['/opds/recent', '/device/backups', '/device/fonts', '/device/info']) expect(await status(path, basic(token)), path).toBe(200);
    expect(await status('/users/auth', kosync(md5String(token)))).toBe(200);
    expect(await status('/users/auth', kosync(md5String(token).toUpperCase()))).toBe(200);
    const info = await fetch(`${context.baseUrl}/device/info`, { headers: { ...HTTPS, ...basic(token) } });
    expect(await info.json()).toEqual({ version: SERVER_VERSION, features: expect.arrayContaining(['library']) });
    expect(await listed()).toEqual([
      { id: expect.any(Number), device_id: expect.stringMatching(/^[0-9a-f]{32}$/), name: 'Salon', model: 'InkPad 4', created_at: expect.any(Number), last_used_at: expect.any(Number) },
    ]);
    // Le mot de passe et la clé de synchronisation servent toujours.
    expect(await status('/device/info', basic(MEMBER_PASSWORD))).toBe(200);
    expect(await status('/users/auth', kosync(md5String(MEMBER_PASSWORD)))).toBe(200);
  });

  it('le jeton n’ouvre ni le site, ni une confirmation, ni l’administration, ni le compte d’un autre', async () => {
    await setUp();
    const token = await pair({}, admin);
    for (const headers of [basic(token, ADMIN_USER), { authorization: `Bearer ${token}` }, { cookie: `elzevir_session=${token}` }]) {
      for (const [method, path] of [
        ['GET', '/api/auth/me'],
        ['GET', '/api/books'],
        ['GET', '/api/users'],
        ['GET', '/api/device-tokens'],
        ['GET', '/api/modules'],
        ['GET', '/api/admin/opds-log'],
        ['POST', '/provider/v1/books'],
      ] as const) {
        expect(await status(path, headers, method), `${method} ${path}`).toBe(401);
      }
    }
    expect((await new ApiClient(context.baseUrl).login(ADMIN_USER, token)).status).toBe(401);
    expect((await admin.request('POST', '/api/auth/sync-key', { json: { password: token } })).status).toBe(403);
    expect((await admin.request('POST', '/api/auth/password', { json: { current: token, next: NEW_PASSWORD } })).status).toBe(403);

    expect(await status('/device/info', basic(token, MEMBER_USER))).toBe(401);
    expect(await status('/users/auth', kosync(md5String(token), MEMBER_USER))).toBe(401);
    // Ni le MD5 du jeton comme mot de passe, ni le jeton lui-même comme clé, ni une empreinte lue dans la base.
    const row = context.db.prepare('SELECT token_sha256, sync_key_sha256 FROM device_tokens').get() as Record<string, string>;
    expect(await status('/device/info', basic(md5String(token), ADMIN_USER))).toBe(401);
    for (const key of [token, ...Object.values(row)]) expect(await status('/users/auth', kosync(key, ADMIN_USER))).toBe(401);
  });

  it('un code faux, expiré ou déjà confirmé donne la même réponse ; le site exige une session', async () => {
    let now = Date.now();
    await setUp();
    const access = new DeviceAccessRepo(context.db, Buffer.alloc(32), () => now);
    const { code, pollToken } = access.start(DEVICE)!;
    now = Math.floor(now / 1000) * 1000;
    expect(access.lookup(context.memberId, code)).toMatchObject({ expires_in: 600 });
    now += 599_000;
    expect(access.poll(pollToken)).toEqual({ status: 'pending' });
    now += 1_000;
    expect(access.lookup(context.memberId, code)).toBeUndefined();
    expect(access.confirm(context.memberId, code)).toBeUndefined();
    expect(access.poll(pollToken)).toEqual({ status: 'gone' });

    // Confirmée, mais récupérée trop tard.
    const late = access.start(DEVICE)!;
    expect(access.confirm(context.memberId, late.code)).toBeDefined();
    now += 600_000;
    expect(access.poll(late.pollToken)).toEqual({ status: 'gone' });
    expect(access.list(context.memberId)).toEqual([]);

    const started = await start();
    const wrong = await lookup(started.code === 'AAAAAA' ? 'CCCCCC' : 'AAAAAA');
    expect((await confirm(started.code)).status).toBe(200);
    for (const client of [member, admin]) {
      for (const answer of [await lookup(started.code, client), await confirm(started.code, client)]) {
        expect(answer).toMatchObject({ status: 404, body: wrong.body as object });
      }
    }
    const visitor = new ApiClient(context.baseUrl);
    expect((await lookup(started.code, visitor)).status).toBe(401);
    expect((await confirm(started.code, visitor)).status).toBe(401);
    expect((await visitor.request('GET', '/api/device-tokens')).status).toBe(401);
  });

  it('deviner un code : dix essais, par compte et par réseau, sans bloquer la connexion', async () => {
    await setUp();
    const { code } = await start();
    for (const partial of ['', 'AAA', 'AAAAAAA', 'OOOOOO']) {
      for (let attempt = 0; attempt < 4; attempt += 1) expect((await lookup(partial)).status).toBe(partial === '' ? 400 : 404);
    }
    const guess = code === 'AAAAAA' ? 'CCCCCC' : 'AAAAAA';
    for (let attempt = 0; attempt < 10; attempt += 1) expect((await (attempt % 2 ? lookup : confirm)(guess)).status).toBe(404);
    const blocked = await lookup(code);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await confirm(code)).status).toBe(429);
    // Même réseau, autre compte.
    expect((await confirm(code, admin)).status).toBe(429);
    expect((await new ApiClient(context.baseUrl).login(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(200);
  });

  it('le blocage suit le compte d’un réseau à l’autre', async () => {
    await setUp({}, { pairingLimiters: { ...generous(), codes: new AttemptLimiter(3) } });
    const from = async (address: string, client: ApiClient) =>
      (
        await fetch(`${context.baseUrl}/api/device-pairings/lookup`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: client.cookie, 'x-forwarded-for': address },
          body: JSON.stringify({ code: 'AAAAAA' }),
        })
      ).status;
    for (const address of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) expect(await from(address, member)).toBe(404);
    expect(await from('203.0.113.4', member)).toBe(429);
    expect(await from('203.0.113.4', admin)).toBe(404);
  });

  it('saturation : dix codes par réseau, IPv6 compris, et nombre total borné', async () => {
    await setUp();
    const from = (address: string) => post('', DEVICE, { 'x-forwarded-for': address });
    for (let count = 0; count < 10; count += 1) expect((await from(`2001:db8:1:2::${count}`)).status).toBe(201);
    const refused = await from('2001:db8:1:2:ffff::1');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await from('2001:db8:1:3::1')).status).toBe(201);

    const insert = context.db.prepare(
      "INSERT INTO device_pairings (code_hmac, poll_sha256, device_id, name, model, expires_at) VALUES (?, ?, 'x', 'x', 'x', ?)",
    );
    const { total } = context.db.prepare('SELECT COUNT(*) AS total FROM device_pairings').get() as { total: number };
    const soon = Math.floor(Date.now() / 1000) + 60;
    for (let index = total; index < MAX_PAIRINGS; index += 1) insert.run(`c${index}`, `p${index}`, soon);
    const full = await from('198.51.100.1');
    expect(full.status).toBe(503);
    expect(Number(full.headers.get('retry-after'))).toBeGreaterThan(0);
    context.db.prepare("UPDATE device_pairings SET expires_at = 1 WHERE device_id = 'x'").run();
    expect((await from('198.51.100.1')).status).toBe(201);
    expect(context.db.prepare('SELECT COUNT(*) AS total FROM device_pairings').get()).toEqual({ total: total + 1 });
  });

  it('interrogations limitées par réseau', async () => {
    await setUp({}, { pairingLimiters: { ...generous(), polls: new AttemptLimiter(2) } });
    const { poll_token: pollToken } = await start();
    expect((await poll(pollToken)).status).toBe(202);
    expect((await poll('elz_poll_inconnu')).status).toBe(410);
    expect((await poll(pollToken)).status).toBe(429);
  });

  it('refuse HTTP, un navigateur, un autre type de contenu et tout champ incorrect', async () => {
    await setUp({}, { pairingLimiters: generous() });
    expect((await post('', DEVICE, { 'x-forwarded-proto': 'http' })).status).toBe(403);
    expect((await post('', DEVICE, { origin: 'https://ailleurs.example' })).status).toBe(403);
    expect((await post('/poll', { poll_token: 'x' }, { origin: 'https://ailleurs.example' })).status).toBe(403);
    expect((await post('', JSON.stringify(DEVICE), { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post('', '{')).status).toBe(400);
    expect((await post('', { ...DEVICE, name: 'x'.repeat(5_000) })).status).toBe(413);
    for (const change of [{ device_id: 'abc' }, { name: ' ' }, { name: undefined }, { model: '' }, { model: 'x'.repeat(81) }, { user_id: 1 }]) {
      expect((await post('', { ...DEVICE, ...change })).status, JSON.stringify(change)).toBe(400);
    }
    expect((await post('/poll', {})).status).toBe(400);
    expect((await post('/poll', { poll_token: { $ne: '' } })).status).toBe(400);
    expect((await post('/autre', {})).status).toBe(404);
    expect(await status('/device/pair', {})).toBe(404);
    expect((await member.request('POST', '/api/device-pairings/confirm', { json: { code: 'AAAAAA', user_id: 1 } })).status).toBe(400);
    expect(context.db.prepare('SELECT COUNT(*) AS n FROM device_pairings').get()).toEqual({ n: 0 });
  });

  it('changer son mot de passe révoque tous les accès, demande confirmée comprise, et seulement les siens', async () => {
    await setUp();
    const token = await pair();
    const other = await pair({ device_id: 'f'.repeat(32) }, admin);
    const confirmed = await start({ device_id: 'a'.repeat(32) });
    await confirm(confirmed.code);
    const waiting = await start({ device_id: 'b'.repeat(32) });
    expect((await member.request('POST', '/api/auth/password', { json: { current: MEMBER_PASSWORD, next: NEW_PASSWORD } })).status).toBe(204);

    expect(await status('/device/info', basic(token))).toBe(401);
    expect(await status('/opds/recent', basic(token))).toBe(401);
    expect(await status('/users/auth', kosync(md5String(token)))).toBe(401);
    expect((await poll(confirmed.poll_token)).status).toBe(410);
    expect((await poll(waiting.poll_token)).status).toBe(202);
    expect(await listed()).toEqual([]);
    expect(await status('/device/info', basic(other, ADMIN_USER))).toBe(200);
    // Un simple réglage ne révoque rien.
    const again = await pair();
    await member.request('PATCH', '/api/auth/me', { json: { language: 'en' } });
    expect(await status('/device/info', basic(again))).toBe(200);
  });

  it('réinitialisation : accès révoqués, et rien à associer tant que le mot de passe est temporaire', async () => {
    await setUp();
    const token = await pair();
    const reset = await admin.request('POST', `/api/users/${context.memberId}/reset-password`);
    const temporary = (reset.body as { temporary_password: string }).temporary_password;
    expect(await status('/device/info', basic(token))).toBe(401);
    expect(await status('/users/auth', kosync(md5String(token)))).toBe(401);

    const { code, poll_token: pollToken } = await start();
    await member.login(MEMBER_USER, temporary);
    for (const answer of [await lookup(code), await confirm(code), await member.request('GET', '/api/device-tokens')]) {
      expect(answer).toMatchObject({ status: 403, body: { code: 'password_change_required' } });
    }
    expect((await poll(pollToken)).status).toBe(202);
    expect(await status('/device/info', basic(temporary))).toBe(403);
    // Même si un accès subsistait.
    await member.request('POST', '/api/auth/password', { json: { current: temporary, next: NEW_PASSWORD } });
    const kept = await pair();
    context.db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run(context.memberId);
    expect(await status('/device/info', basic(kept))).toBe(403);
  });

  it('chacun ne voit et ne révoque que ses accès ; une révocation vaut aussitôt ; ils partent avec le compte', async () => {
    await setUp();
    const token = await pair();
    const [{ id }] = (await listed()) as [{ id: number }];
    expect(await listed(admin)).toEqual([]);
    expect((await admin.request('DELETE', `/api/device-tokens/${id}`)).status).toBe(404);
    expect((await member.request('DELETE', '/api/device-tokens/abc')).status).toBe(404);
    expect((await member.request('DELETE', `/api/device-tokens/${id}`)).status).toBe(204);
    expect((await member.request('DELETE', `/api/device-tokens/${id}`)).status).toBe(404);
    // Une liseuse révoquée qui insiste ne bloque pas la connexion de son réseau.
    for (let attempt = 0; attempt < 12; attempt += 1) expect(await status('/device/info', basic(token))).toBe(401);
    expect(await status('/device/info', basic(MEMBER_PASSWORD))).toBe(200);

    await pair();
    const confirmed = await start({ device_id: 'a'.repeat(32) });
    await confirm(confirmed.code);
    context.users.deleteAccount(context.adminId, context.memberId, 'delete');
    expect(context.db.prepare('SELECT (SELECT COUNT(*) FROM device_tokens) + (SELECT COUNT(*) FROM device_pairings) AS n').get()).toEqual({ n: 0 });
    expect((await poll(confirmed.poll_token)).status).toBe(410);
  });

  it('associer de nouveau la même liseuse remplace son accès, une fois le nouveau remis', async () => {
    await setUp();
    const first = await pair();
    const { code, poll_token: pollToken } = await start({ device_id: DEVICE.device_id.toUpperCase(), name: 'Chambre' });
    expect((await lookup(code)).body).toMatchObject({ replaces: true });
    expect((await lookup(code, admin)).body).toMatchObject({ replaces: false });
    await confirm(code);
    expect(await status('/device/info', basic(first))).toBe(200);
    const second = (await poll(pollToken)).body['token'] as string;
    expect(await status('/device/info', basic(first))).toBe(401);
    expect(await status('/device/info', basic(second))).toBe(200);
    expect(await listed()).toMatchObject([{ name: 'Chambre' }]);

    // Une sauvegarde ou un inventaire donne le nom actuel.
    const sent = await fetch(`${context.baseUrl}/device/inventory`, {
      method: 'PUT',
      headers: { ...HTTPS, ...basic(second), 'content-type': 'application/json' },
      body: JSON.stringify({ format: 1, device: 'InkPad 4', ...DEVICE, name: 'Bureau', books: [] }),
    });
    expect(sent.status).toBe(200);
    expect(await listed()).toMatchObject([{ name: 'Bureau' }]);
  });

  it('nombre d’accès par compte borné, demandes confirmées comprises', async () => {
    await setUp({}, { pairingLimiters: generous() });
    const id = (index: number) => index.toString(16).padStart(32, '0');
    for (let index = 1; index < MAX_DEVICE_TOKENS; index += 1) await pair({ device_id: id(index) });
    const last = await start({ device_id: id(100) });
    expect((await confirm(last.code)).status).toBe(200);
    const extra = await start({ device_id: id(101) });
    expect((await confirm(extra.code)).status).toBe(409);
    expect((await poll(extra.poll_token)).status).toBe(202);
    await pair({ device_id: id(1) });
    expect((await poll(last.poll_token)).status).toBe(200);
    expect(await listed()).toHaveLength(MAX_DEVICE_TOKENS);
  });

  it('interrogations simultanées : l’accès n’est remis qu’une fois', async () => {
    await setUp();
    const { code, poll_token: pollToken } = await start();
    await confirm(code);
    const answers = await Promise.all(Array.from({ length: 8 }, () => poll(pollToken)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, ...Array<number>(7).fill(410)]);
    const twice = await start({ device_id: 'c'.repeat(32) });
    const confirmations = await Promise.all([confirm(twice.code), confirm(twice.code, admin)]);
    expect(confirmations.map((answer) => answer.status).sort()).toEqual([200, 404]);
  });

  it('refuse un accès révoqué pendant l’envoi d’un livre', async () => {
    await setUp();
    const token = await pair();
    const reply = await new Promise<string>((resolve, reject) => {
      const head = '--x\r\nContent-Disposition: form-data; name="file"; filename="a.epub"\r\n\r\n';
      const tail = 'contenu\r\n--x--\r\n';
      const socket = connect(Number(new URL(context.baseUrl).port), '127.0.0.1', () => {
        socket.write(
          `POST /device/books HTTP/1.1\r\nHost: x\r\nConnection: close\r\nX-Forwarded-Proto: https\r\nAuthorization: ${basic(token).authorization}\r\n` +
            `Content-Type: multipart/form-data; boundary=x\r\nContent-Length: ${head.length + tail.length}\r\n\r\n${head}`,
        );
        setTimeout(() => {
          context.db.prepare('DELETE FROM device_tokens').run();
          socket.write(tail);
        }, 200);
      });
      let received = '';
      socket.on('data', (chunk) => (received += chunk.toString()));
      socket.on('close', () => resolve(received));
      socket.on('error', reject);
    });
    expect(reply).toMatch(/^HTTP\/1\.1 401 /);
  });

  it('ni code ni jeton dans la base, les journaux ou les réponses du site ; une attente n’encombre pas le journal', async () => {
    const written: string[] = [];
    const capture = (chunk: unknown) => (written.push(String(chunk)), true);
    vi.spyOn(process.stdout, 'write').mockImplementation(capture as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(capture as never);
    await setUp();
    clearOpdsRequests();
    const { code, poll_token: pollToken } = await start();
    const stored = () => JSON.stringify([context.db.prepare('SELECT * FROM device_pairings').all(), context.db.prepare('SELECT * FROM device_tokens').all()]);
    for (const secret of [code, pollToken]) expect(stored()).not.toContain(secret);
    await poll(pollToken);
    expect(listOpdsRequests()).toMatchObject([{ path: '/device/pair', status: 201 }]);
    await confirm(code);
    const token = (await poll(pollToken)).body['token'] as string;
    // Rangés au mauvais endroit par un client mal réglé.
    await fetch(`${context.baseUrl}/device/pair/${token}?t=${pollToken}`, { headers: { ...HTTPS, 'user-agent': `x ${token}` } });
    await fetch(`${context.baseUrl}/opds/`, { headers: { ...HTTPS, ...basic('x', token) } });
    await status('/users/auth', kosync(md5String(token)));
    const traces = [stored(), written.join(''), JSON.stringify(listOpdsRequests(200)), JSON.stringify(await listed())];
    for (const trace of traces) for (const secret of [token, md5String(token), pollToken]) expect(trace).not.toContain(secret);
    expect(written.join('')).not.toContain(code);
    expect(written.join('')).toContain('[device] 200 POST /device/pair/poll');
  });

  it('ramène une adresse à son réseau, et un code à sa forme exacte', async () => {
    await setUp();
    const key = (ip: string) => networkKey({ ip } as Request);
    expect(key('203.0.113.7')).toBe('203.0.113.7');
    expect(key('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(key('2001:0DB8:0:2:3:4:5:6')).toBe(key('2001:db8:0:2::9'));
    expect(key('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(key('::1')).toBe('0:0:0:0::/64');
    expect(key('64:ff9b::203.0.113.7')).toBe('64:ff9b:0:0::/64');
    expect(key('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(normalizeCode('k7m 4px')).toBe('K7M4PX');
    for (const wrong of ['K7M4P', 'K7M4PXX', 'K7M4P0', '']) expect(normalizeCode(wrong)).toBeNull();
  });
});
