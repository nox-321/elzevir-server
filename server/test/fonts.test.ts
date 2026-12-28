import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { fontFileName } from '../src/fonts/files.js';
import { readFont } from '../src/fonts/sfnt.js';
import { FONT_LIMITS } from '../src/repos/fonts.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildFont } from './helpers/font-fixture.js';

const MEBIBYTE = 1024 * 1024;

describe('reconnaissance d’une police', () => {
  it('lit la famille et le style, en anglais de préférence', () => {
    expect(readFont(buildFont({ family: 'Essai Élan', style: 'Bold Italic' }))).toEqual({ format: 'ttf', family: 'Essai Élan', style: 'Bold Italic' });
    expect(readFont(buildFont({ outlines: 'CFF ' }))).toEqual({ format: 'otf', family: 'Essai Plume', style: 'Regular' });
  });

  it('retire les caractères de contrôle et borne le nom', () => {
    expect(readFont(buildFont({ family: 'A\u0000B\n\u202eC' }))?.family).toBe('A B C');
    expect(readFont(buildFont({ family: 'x'.repeat(5000) }))?.family).toHaveLength(100);
  });

  it.each([
    ['fichier vide', Buffer.alloc(0)],
    ['texte', Buffer.from('<!DOCTYPE html><html></html>')],
    ['octets au hasard', randomBytes(5000)],
    ['collection', buildFont({ signature: 0x74746366 })],
    ['WOFF', buildFont({ signature: 0x774f4646 })],
    ['WOFF2', buildFont({ signature: 0x774f4632 })],
    ['tronquée', buildFont().subarray(0, -10)],
    ['en-tête seul', buildFont().subarray(0, 12)],
    ['sans nom', buildFont({ without: ['name'] })],
    ['sans dessin', buildFont({ without: ['glyf'] })],
    ['sans correspondance des caractères', buildFont({ without: ['cmap'] })],
  ])('refuse : %s', (_label, data) => {
    expect(readFont(data)).toBeNull();
  });

  it('ne lève jamais d’erreur sur une police abîmée', () => {
    const font = buildFont();
    for (let i = 0; i < 20_000; i += 1) {
      const damaged = Buffer.from(font);
      for (let j = 0; j < 4; j += 1) damaged[Math.floor(Math.random() * damaged.length)] = Math.floor(Math.random() * 256);
      expect(() => readFont(damaged)).not.toThrow();
    }
  });

  it('assainit le nom de fichier', () => {
    expect(fontFileName('../../etc/Été (gras).ttf')).toBe('Ete-gras');
    expect(fontFileName('C:\\polices\\EB Garamond.v2.otf')).toBe('EB-Garamond-v2');
    expect(fontFileName('漢字.ttf')).toBe('police');
    expect(fontFileName(`${'a'.repeat(300)}.ttf`)).toHaveLength(60);
  });
});

describe('Polices de la liseuse', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;

  beforeAll(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
  });

  afterEach(async () => {
    for (const client of [admin, member]) {
      for (const { id } of (await client.request('GET', '/api/fonts')).body as Array<{ id: number }>) await client.request('DELETE', `/api/fonts/${id}`);
    }
    expect(files()).toEqual([]);
  });

  afterAll(async () => {
    await context.close();
  });

  const files = () => [...readdirSync(context.config.fontsDir), ...readdirSync(context.config.tmpDir)];

  function send(client: ApiClient, data: Buffer, fileName = 'police.ttf') {
    const form = new FormData();
    form.append('file', new Blob([data]), fileName);
    return client.request('POST', '/api/fonts', { form });
  }

  async function device(path: string, user = MEMBER_USER, password = MEMBER_PASSWORD, https = true) {
    const response = await fetch(`${context.baseUrl}/device/fonts${path}`, {
      headers: {
        authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`,
        ...(https ? { 'x-forwarded-proto': 'https' } : {}),
      },
    });
    return { status: response.status, headers: response.headers, data: Buffer.from(await response.arrayBuffer()) };
  }

  const list = async (user?: string, password?: string) => JSON.parse((await device('', user, password)).data.toString()) as { format: number; fonts: Array<{ id: number }> };

  it('dépôt, liste, lecture par la liseuse, suppression', async () => {
    const font = buildFont();
    // L'extension annoncée ne compte pas.
    const added = await send(member, font, 'Ma police.otf');
    expect(added.status).toBe(201);
    expect(added.body).toEqual({ id: expect.any(Number) as number, family: 'Essai Plume', style: 'Regular', size: font.length, already_present: false });
    const { id } = added.body as { id: number };

    const sha256 = createHash('sha256').update(font).digest('hex');
    expect(await list()).toEqual({ format: 1, fonts: [{ id, name: 'Ma-police.ttf', family: expect.any(String), style: expect.any(String), size: font.length, sha256 }] });
    const file = await device(`/${id}`);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-length')).toBe(String(font.length));
    expect(file.data.equals(font)).toBe(true);

    expect((await member.request('DELETE', `/api/fonts/${id}`)).status).toBe(204);
    expect(await list()).toEqual({ format: 1, fonts: [] });
    expect((await device(`/${id}`)).status).toBe(404);
    expect((await member.request('DELETE', `/api/fonts/${id}`)).status).toBe(404);
  });

  it('ne garde qu’une fois un même fichier', async () => {
    const first = await send(member, buildFont(), 'a.ttf');
    const again = await send(member, buildFont(), 'b.ttf');
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ...(first.body as object), already_present: true });
    expect((await list()).fonts).toHaveLength(1);
  });

  it('ne montre rien d’un compte à un autre', async () => {
    const { id } = (await send(admin, buildFont())).body as { id: number };
    expect((await member.request('GET', '/api/fonts')).body).toEqual([]);
    expect((await list()).fonts).toEqual([]);
    expect((await device(`/${id}`)).status).toBe(404);
    expect((await member.request('DELETE', `/api/fonts/${id}`)).status).toBe(404);
    // Le même fichier déposé par l'autre compte est une autre police, et ne révèle pas la première.
    expect((await send(member, buildFont())).status).toBe(201);
    expect((await list(ADMIN_USER, ADMIN_PASSWORD)).fonts).toHaveLength(1);
  });

  it('refuse ce qui n’est pas une police, sans rien garder', async () => {
    const refused = await send(member, Buffer.from('texte'), 'faux.ttf');
    expect(refused.status).toBe(415);
    expect((refused.body as { error: string }).error).toContain('TrueType');
    expect((await send(member, buildFont({ signature: 0x774f4632 }), 'web.ttf')).status).toBe(415);
    expect((await member.request('POST', '/api/fonts', { form: new FormData() })).status).toBe(400);
    expect(files()).toEqual([]);
  });

  it('refuse un fichier de plus de 10 Mo', async () => {
    const refused = await send(member, buildFont({ filler: Buffer.alloc(FONT_LIMITS.fileBytes) }));
    expect(refused.status).toBe(413);
    expect((refused.body as { error: string }).error).toContain('10 Mo');
    expect(files()).toEqual([]);
  });

  it('refuse au-delà de 100 Mo par compte', async () => {
    const big = (i: number) => buildFont({ filler: Buffer.concat([Buffer.from([i]), Buffer.alloc(FONT_LIMITS.fileBytes - 1000)]) });
    for (let i = 0; i < 10; i += 1) expect((await send(member, big(i))).status).toBe(201);
    const refused = await send(member, buildFont({ filler: Buffer.alloc(MEBIBYTE) }));
    expect(refused.status).toBe(409);
    expect((refused.body as { error: string }).error).toContain('100 Mo');
    expect(files()).toHaveLength(10);
    expect((await send(admin, big(0))).status).toBe(201);
  });

  it('refuse au-delà de 40 polices par compte, même envoyées ensemble', async () => {
    const statuses = await Promise.all(Array.from({ length: 45 }, (_, i) => send(member, buildFont({ family: `Essai ${i}` })).then(({ status }) => status)));
    expect(statuses.filter((status) => status === 201)).toHaveLength(40);
    expect(statuses.filter((status) => status === 409)).toHaveLength(5);
    expect(files()).toHaveLength(40);
  });

  it('exige HTTPS et le mot de passe côté liseuse, une session côté web', async () => {
    expect((await device('', MEMBER_USER, MEMBER_PASSWORD, false)).status).toBe(403);
    expect((await device('', MEMBER_USER, 'faux')).status).toBe(401);
    expect((await device('/abc')).status).toBe(404);
    expect((await new ApiClient(context.baseUrl).request('GET', '/api/fonts')).status).toBe(401);
  });

  it('efface les polices d’un compte supprimé', async () => {
    const { id: userId } = (await admin.request('POST', '/api/users', { json: { username: 'ephemere' } })).body as { id: number };
    const added = context.db
      .prepare<[number], { id: number }>(
        "INSERT INTO fonts (user_id, name, format, family, style, size, sha256) VALUES (?, 'a', 'ttf', 'A', 'Regular', 1, 'x') RETURNING id",
      )
      .get(userId)!;
    const file = `${context.config.fontsDir}/${added.id}.ttf`;
    writeFileSync(file, 'x');
    expect((await admin.request('DELETE', `/api/users/${userId}`)).status).toBe(204);
    expect(existsSync(file)).toBe(false);
  });
});
