import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearOpdsRequests, listOpdsRequests } from '../src/opds/request-log.js';
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  ApiClient,
  MEMBER_PASSWORD,
  MEMBER_USER,
  createTestContext,
  type TestContext,
} from './helpers/context.js';

function basic(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

describe('journal des requêtes OPDS', () => {
  let context: TestContext;

  beforeEach(async () => {
    context = await createTestContext({ OPDS_ALLOW_HTTP: 'true' });
    clearOpdsRequests();
  });

  afterEach(async () => {
    clearOpdsRequests();
    await context.close();
  });

  it('enregistre une requête non authentifiée avec son motif', async () => {
    const response = await fetch(`${context.baseUrl}/opds/`, {
      headers: { 'user-agent': 'KOReader/2026.07.1' },
    });
    expect(response.status).toBe(401);

    const [entry] = listOpdsRequests(1);
    expect(entry).toBeDefined();
    expect(entry?.status).toBe(401);
    expect(entry?.reason).toBe('unauthorized');
    expect(entry?.path).toBe('/opds/');
    expect(entry?.userAgent).toContain('KOReader');
  });

  it('enregistre le nom d’utilisateur et le nombre d’entrées du flux', async () => {
    const response = await fetch(`${context.baseUrl}/opds/recent`, {
      headers: { authorization: basic(ADMIN_USER, ADMIN_PASSWORD) },
    });
    expect(response.status).toBe(200);

    const [entry] = listOpdsRequests(1);
    expect(entry?.username).toBe(ADMIN_USER);
    expect(entry?.entries).toBe(0);
    expect(entry?.reason).toBeNull();
  });

  it('réserve le journal à l’admin et le vide sur demande', async () => {
    await fetch(`${context.baseUrl}/opds/`);
    expect(listOpdsRequests().length).toBeGreaterThan(0);

    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    const list = await admin.request('GET', '/api/admin/opds-log');
    expect(list.status).toBe(200);
    expect(Array.isArray((list.body as { entries: unknown[] }).entries)).toBe(true);

    const member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    expect((await member.request('GET', '/api/admin/opds-log')).status).toBe(403);

    expect((await admin.request('DELETE', '/api/admin/opds-log')).status).toBe(204);
    expect(listOpdsRequests().length).toBe(0);
  });
});
