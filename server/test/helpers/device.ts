import { expect } from 'vitest';
import { ApiClient, type TestContext } from './context.js';

const HTTPS = { 'x-forwarded-proto': 'https' };
export const deviceId = (n: number): string => n.toString(16).padStart(32, '0');

/** Liseuse d'un compte, réglée avec le mot de passe ou associée par code (`pair`). Le serveur doit avoir `TRUST_PROXY: '1'`. */
export class FakeDevice {
  constructor(
    readonly context: TestContext,
    readonly user: string,
    readonly password: string,
    readonly n: number,
  ) {}

  static async pair(context: TestContext, client: ApiClient, user: string, n: number): Promise<FakeDevice> {
    const post = (json: unknown, url: string) =>
      fetch(`${context.baseUrl}${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...HTTPS }, body: JSON.stringify(json) });
    const { code, poll_token } = (await (await post({ device_id: deviceId(n), name: `Liseuse ${n}`, model: 'L' }, '/device/pair')).json()) as { code: string; poll_token: string };
    expect((await client.request('POST', '/api/device-pairings/confirm', { json: { code } })).status).toBe(200);
    const { token } = (await (await post({ poll_token }, '/device/pair/poll')).json()) as { token: string };
    return new FakeDevice(context, user, token, n);
  }

  async raw(method: string, url: string, json?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${this.context.baseUrl}${url}`, {
      method,
      headers: {
        ...HTTPS,
        authorization: `Basic ${Buffer.from(`${this.user}:${this.password}`).toString('base64')}`,
        'user-agent': 'KOReader/2026.07.1',
        ...(json !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(json !== undefined && { body: JSON.stringify(json) }),
    });
  }

  async call<T = Record<string, unknown>>(method: string, url: string, json?: unknown): Promise<{ status: number; body: T }> {
    const response = await this.raw(method, url, json);
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
  }

  inventory(books: string[]): Promise<{ status: number; body: Record<string, unknown> }> {
    return this.call('PUT', '/device/inventory', { format: 1, device: 'L', device_id: deviceId(this.n), name: `Liseuse ${this.n}`, model: 'L', books });
  }
}

/** Empreinte partielle actuelle du livre `id` (entrée de bibliothèque). */
export function partialOf(context: TestContext, id: number): string {
  return context.db
    .prepare<[number], { partial_md5: string }>(
      'SELECT h.partial_md5 FROM document_hashes h JOIN library_entries e ON e.book_id = h.book_id WHERE e.id = ? AND h.is_current = 1',
    )
    .get(id)!.partial_md5;
}
