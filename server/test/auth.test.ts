import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { DeviceAccessRepo } from '../src/repos/device-access.js';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AttemptLimiter } from '../src/auth/bruteforce.js';
import { createBasicAuth } from '../src/auth/basic.js';
import { constantTimeEquals, createKosyncAuth } from '../src/auth/kosync.js';
import { hashPassword, validatePasswordStrength, verifyPassword } from '../src/auth/password.js';
import { bootstrapAdmin } from '../src/bootstrap.js';
import { ConfigError } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { md5String } from '../src/epub/hash.js';
import { UsersRepo } from '../src/repos/users.js';
import { ADMIN_PASSWORD, ADMIN_USER, createTestContext, type TestContext } from './helpers/context.js';

describe('mots de passe', () => {
  it('hache en argon2id et vérifie', async () => {
    const hash = await hashPassword('un mot de passe solide');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'un mot de passe solide')).toBe(true);
    expect(await verifyPassword(hash, 'autre chose')).toBe(false);
    expect(await verifyPassword('pas un hash', 'x')).toBe(false);
  });

  it('impose 12 caractères minimum et refuse les mots de passe courants', () => {
    expect(validatePasswordStrength('court')).toMatch(/au moins 12 caractères/);
    expect(validatePasswordStrength('azertyuiop123')).toMatch(/trop courant/);
    expect(validatePasswordStrength('PASSWORD123456')).toMatch(/trop courant/);
    expect(validatePasswordStrength('aaaaaaaaaaaaaa')).toMatch(/répétitif/);
    expect(validatePasswordStrength('une phrase de passe correcte')).toBeNull();
  });
});

describe('anti-bruteforce', () => {
  it('bloque après 10 échecs sur 15 minutes puis libère', () => {
    let now = 1_000_000;
    const limiter = new AttemptLimiter(10, 15 * 60 * 1000, () => now);
    for (let i = 0; i < 9; i += 1) limiter.recordFailure('1.2.3.4');
    expect(limiter.retryAfterSeconds('1.2.3.4')).toBe(0);
    limiter.recordFailure('1.2.3.4');
    expect(limiter.retryAfterSeconds('1.2.3.4')).toBeGreaterThan(0);
    expect(limiter.retryAfterSeconds('5.6.7.8')).toBe(0);
    now += 15 * 60 * 1000 + 1;
    expect(limiter.retryAfterSeconds('1.2.3.4')).toBe(0);
  });
});

describe('bootstrap administrateur', () => {
  it('crée l’admin avec une clé de sync aléatoire uniquement si la base est vide', async () => {
    const users = new UsersRepo(openDatabase(':memory:'));
    await expect(bootstrapAdmin(users, { adminUser: null, adminPassword: null })).rejects.toBeInstanceOf(ConfigError);
    await expect(bootstrapAdmin(users, { adminUser: 'a', adminPassword: 'court' })).rejects.toThrow(/ADMIN_PASSWORD refusé/);
    expect(await bootstrapAdmin(users, { adminUser: 'boss', adminPassword: ADMIN_PASSWORD })).toBe(true);
    const admin = users.findByUsername('BOSS');
    expect(admin?.role).toBe('admin');
    expect(admin?.sync_key_md5).toMatch(/^[0-9a-f]{32}$/);
    expect(admin?.sync_key_md5).not.toBe(md5String(ADMIN_PASSWORD));
    expect(admin?.password_hash.startsWith('$argon2id$')).toBe(true);
    expect(await bootstrapAdmin(users, { adminUser: 'autre', adminPassword: ADMIN_PASSWORD })).toBe(false);
    expect(users.count()).toBe(1);
  });
});

describe('basicAuth et kosyncAuth', () => {
  let context: TestContext;
  let server: ReturnType<ReturnType<typeof express>['listen']>;
  let base: string;

  beforeAll(async () => {
    context = await createTestContext();
    const app = express();
    const access = new DeviceAccessRepo(context.db, Buffer.alloc(32));
    app.get('/opds', createBasicAuth(context.users, access, new AttemptLimiter()), (req, res) => {
      res.json({ user: req.user?.username });
    });
    app.get('/sync', createKosyncAuth(context.users, access, new AttemptLimiter()), (req, res) => {
      res.json({ user: req.user?.username });
    });
    app.use((error: { status?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(error.status ?? 500).json({ error: error.message });
    });
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await context.close();
  });

  const basic = (user: string, password: string): Record<string, string> => ({
    authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
  });

  it('Basic : accepte les bons identifiants, sinon 401 avec realm Elzevir', async () => {
    const ok = await fetch(`${base}/opds`, { headers: basic(ADMIN_USER, ADMIN_PASSWORD) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ user: ADMIN_USER });

    for (const headers of [{}, basic(ADMIN_USER, 'faux'), basic('inconnu', 'faux')]) {
      const denied = await fetch(`${base}/opds`, { headers });
      expect(denied.status).toBe(401);
      expect(denied.headers.get('www-authenticate')).toContain('realm="Elzevir"');
    }
  });

  it('kosync : compare x-auth-key (MD5) à sync_key_md5', async () => {
    const key = md5String('clé de synchronisation');
    context.users.updateSyncKey(context.adminId, key);
    const ok = await fetch(`${base}/sync`, { headers: { 'x-auth-user': ADMIN_USER, 'x-auth-key': key } });
    expect(ok.status).toBe(200);
    expect((await fetch(`${base}/sync`, { headers: { 'x-auth-user': ADMIN_USER, 'x-auth-key': md5String('faux') } })).status).toBe(401);
    expect((await fetch(`${base}/sync`, { headers: { 'x-auth-user': 'inconnu', 'x-auth-key': key } })).status).toBe(401);
    expect((await fetch(`${base}/sync`)).status).toBe(401);
  });

  it('comparaison à temps constant sans fuite de longueur', () => {
    expect(constantTimeEquals('abc', 'abc')).toBe(true);
    expect(constantTimeEquals('abc', 'abd')).toBe(false);
    expect(constantTimeEquals('abc', 'abcd')).toBe(false);
    expect(createHash('md5').update('x').digest('hex')).toBe(md5String('x'));
  });
});
