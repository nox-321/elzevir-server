import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, createTestContext, MEMBER_PASSWORD, MEMBER_USER, type TestContext } from './helpers/context.js';
import { deviceId, FakeDevice, partialOf } from './helpers/device.js';
import { buildEpub } from './helpers/epub-fixture.js';
import { parseBody } from './helpers/mini-dom.js';

const BODY = `<html><head><title>t</title></head><body>
<h1>Un</h1>
<p>Début du premier paragraphe,
    replié sur <em>deux lignes</em> par l'éditeur.<!-- coupure --> Suite après un commentaire.</p>
<div>
  Texte libre avant un bloc <p>Bloc au milieu du texte libre</p> texte libre qui le suit
</div>
<p><![CDATA[Section brute &c. ]]>puis le texte ordinaire</p>
<p> <span> Espaces </span> <span>entre deux morceaux</span> </p>
<pre>Vers préformaté,
   avec son retrait gardé</pre>
<p>\u{1f4da} Hors du plan de base \u{1f600} et la suite</p>
<ul><li>Premier point</li>
<li><p>Second point, dans un paragraphe</p></li></ul>
</body></html>`;

/** Relevé dans KOReader 2026.07.1 : ce que le vrai moteur trouve à chaque position. */
const KOREADER: Array<[xpointer: string, text: string]> = [
  ['h1/text().0', 'Un\nDébut du premier paragraphe'],
  ['p[1]/text()[1].30', "eplié sur deux lignes par l'éd"],
  ['p[1]/em/text().5', "lignes par l'éditeur. Suite ap"],
  ['p[1]/text()[2].5', "l'éditeur. Suite après un comm"],
  ['p[1]/text()[3].1', 'Suite après un commentaire.\n T'],
  ['div/text()[1].1', 'Texte libre avant un bloc \nBlo'],
  ['div/p/text().8', 'milieu du texte libre\n texte l'],
  ['div/text()[2].1', 'texte libre qui le suit \nSecti'],
  ['p[2]/text()[1].8', 'brute &c. puis le texte ordina'],
  ['p[2]/text()[2].5', 'le texte ordinaire\n Espaces  e'],
  ['p[3]/span[1]/text().1', 'Espaces  entre deux morceaux \n'],
  ['p[3]/span[2]/text().6', 'deux morceaux \nVers préformaté'],
  ['pre/text().20', 'avec son retrait gardé\n📚 Hors '],
  ['p[4]/text().25', 'et la suite\nPremier point\nSeco'],
  ['p[4]/text().2', 'Hors du plan de base 😀 et la s'],
  ['ul/li[1]/text().8', 'point\nSecond point, dans un pa'],
  ['ul/li[2]/p/text().7', 'point, dans un paragraphe'],
];

describe('passage d’une position du navigateur à KOReader, et retour', () => {
  const load = (name: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/reader/${name}.ts`, import.meta.url))).href);
  let anchor: any, xpointer: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  beforeAll(async () => {
    [anchor, xpointer] = await Promise.all(['textAnchor', 'xpointer'].map(load));
  });

  it.each(KOREADER)('%s', (path, expected) => {
    const body = parseBody(BODY);
    const text = new anchor.DocumentText(body);
    const full = `/body/DocFragment[2]/body/${path}`;
    const at = xpointer.resolveXPointer(body, xpointer.parseXPointer(full).path);
    const index = text.indexAt(at.container, at.offset);
    expect(text.text.slice(index)).toMatch(new RegExp(`^${anchor.normalizeText(expected).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    expect(xpointer.toXPointer(text.pointAt(index), 2, 3)).toBe(full);
  });

  it('accepte les formes voisines, refuse ce qui ne se devine pas', () => {
    const body = parseBody(BODY);
    expect(xpointer.parseXPointer('/body/DocFragment/body/p.0')).toEqual({ fragment: 1, path: '/p.0' });
    expect(xpointer.parseXPointer('/body/DocFragment[4].0')).toEqual({ fragment: 4, path: '' });
    expect(['12', '/body/p[1]', '/html/body/p', ''].map(xpointer.parseXPointer)).toEqual([null, null, null, null]);
    expect(['/p[9]/text().0', '/p[1]/text()[7].0', '/p[1]/text()/b', '/p[x]'].map((path) => xpointer.resolveXPointer(body, path))).toEqual([null, null, null, null]);
    const from = (inner: string) => {
      const text = new anchor.DocumentText(parseBody(`<html><body>${inner}</body></html>`));
      return xpointer.toXPointer(text.pointAt(3), 1, 1);
    };
    expect(from('<p>simple</p>')).toBe('/body/DocFragment/body/p/text().3');
    expect([from(`<p>${'mot '.repeat(2_500)}</p>`), from('<pre>a\tbcdef</pre>'), from('<p><math><mi>abcdef</mi></math></p>')]).toEqual([null, null, null]);
  });

  it('compare les textes sans césure, espaces ni formes d’apostrophes', () => {
    expect(anchor.normalizeText('« L’é\u00adté\u202f! » —\n fin\u200b…')).toBe('"L\'été!"-fin...');
    const long = 'a'.repeat(30);
    expect([anchor.textsAgree(long, `${long}suite`), anchor.textsAgree('court', 'court'), anchor.textsAgree(long, `b${long}`)]).toEqual([true, false, false]);
  });

  it('envoie le début de page tel qu’il est dans le livre, espaces compris, et le retrouve', async () => {
    const isInline = (element: { localName: string }) => xpointer.INLINE.has(element.localName);
    const next = '<html><body><p>Chapitre <b>suivant</b> :</p><math><mi>x</mi></math><p>est l’inconnue… Fin.</p></body></html>';
    const texts = [BODY, next].map((source) => new anchor.DocumentText(parseBody(source)));
    const all: string = texts[0].text + texts[1].text;
    expect(anchor.pageText(texts, 0, isInline)).toMatch(
      /^Un\nDébut du premier paragraphe, replié sur deux lignes par l'éditeur\. Suite après un commentaire\.\nTexte libre avant un bloc\nBloc au milieu/,
    );
    expect(anchor.pageText(texts, texts[0].text.length - 10, isInline)).toBe('paragraphe\nChapitre suivant :\n\u{1d465}\nest l’inconnue… Fin.');
    for (let index = 0; index < texts[0].text.length; index += 1) {
      const sent: string = anchor.pageText(texts, index, isInline);
      expect(sent.length).toBeLessThanOrEqual(1_000);
      // Un caractère de deux unités, ou « … », n'est jamais coupé.
      const expected = all.slice(index, index + anchor.ANCHOR_LENGTH);
      if (!/^[\udc00-\udfff]/.test(expected)) expect(anchor.normalizeText(sent).startsWith(expected)).toBe(true);
    }
    const index = texts[0].text.indexOf('Blocaumilieu');
    const sizes = texts.map(({ text }) => text.length);
    const found = await anchor.findText(anchor.pageText(texts, index, isInline), { section: null, index: null, percentage: 0 }, sizes, async (i: number) => texts[i]);
    expect(found).toEqual({ section: 0, index });
  });

  it('retrouve un surlignage : là où il est attendu, sinon au plus près ; sans repère, seulement s’il est sûr', () => {
    const text = 'motauncommencement.motaumilieu.motalafin.passageunique.';
    expect(anchor.findQuote(text, 'mot', 19, true)).toBe(19);
    expect(anchor.findQuote(text, 'mot', 28, true)).toBe(31);
    expect(anchor.findQuote(text, 'mot', null, true)).toBe(0);
    expect(['mot', 'fin', 'passageunique', 'absentdulivre', ''].map((quote) => anchor.findQuote(text, quote, null, false))).toEqual([null, null, text.indexOf('passage'), null, null]);
  });

  it('cherche le texte : même chapitre d’abord, puis au plus près ; rien si ce n’est pas sûr', async () => {
    const refrain = 'Refrain qui revient plusieurs fois dans le livre, mot pour mot, chapitre après chapitre.';
    const chapters = [`${refrain} Un.`, `Autre début. ${refrain} Deux. ${'Remplissage. '.repeat(30)} ${refrain} Encore.`, 'Rien ici.', `${refrain} Fin.`].map(
      (inner) => new anchor.DocumentText(parseBody(`<html><body><p>${inner}</p></body></html>`)),
    );
    const sizes = chapters.map(({ text }) => text.length);
    const find = (section: number | null, index: number | null, percentage: number, text = refrain) =>
      anchor.findText(text, { section, index, percentage }, sizes, async (i: number) => chapters[i]);
    const second = chapters[1].text.lastIndexOf(anchor.normalizeText(refrain));
    expect(await find(1, 400, 0)).toEqual({ section: 1, index: second });
    expect(await find(1, 0, 1)).toEqual({ section: 1, index: 11 });
    expect(await find(2, null, 0.99)).toEqual({ section: 3, index: 0 });
    expect(await find(null, null, 0)).toEqual({ section: 0, index: 0 });
    expect(await find(0, 0, 0, 'Un passage qui ne figure nulle part dans ce livre')).toBeNull();
    expect(await find(0, 0, 0, 'Refrain')).toBeNull();
    // Un numéro de page que la liseuse cache, au début.
    expect(await find(0, 0, 0, `Page 235 ${refrain}`)).toMatchObject({ section: 0 });
  });
});

describe('repère par le texte : échanges avec la liseuse', () => {
  let context: TestContext;
  let member: ApiClient;
  let device: FakeDevice;
  let id: number;
  let book: string;
  const XP = '/body/DocFragment[2]/body/p[3]/text().7';
  const anchorOf = (xpointer: string | null) => ({ xpointer, text: 'Début de la page', fragment: 2, fragment_progress: 0.25 });
  const locator = { href: 'c1.xhtml', progression: 0.5, cfi: 'epubcfi(/6/4!/4/2)' };

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    device = new FakeDevice(context, MEMBER_USER, MEMBER_PASSWORD, 1);
    id = ((await member.upload(await buildEpub({ title: 'Lecture' }))).body as { id: number }).id;
    book = partialOf(context, id);
  });
  afterEach(() => context.close());

  const kosync = async (method: string, url: string, body?: unknown): Promise<Record<string, unknown>> => {
    const row = context.db.prepare('SELECT sync_key_md5 AS k FROM users WHERE username = ?').get(MEMBER_USER) as { k: string } | undefined;
    const response = await fetch(`${context.baseUrl}${url}`, {
      method,
      headers: { 'x-forwarded-proto': 'https', 'x-auth-user': MEMBER_USER, 'x-auth-key': row!.k, 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as Record<string, unknown>;
  };
  const save = (xpointer: string | null) => member.request('PUT', `/api/books/${id}/progress`, { json: { percentage: 0.4, locator: { ...locator, device: anchorOf(xpointer) } } });
  const age = (seconds: number) => context.db.prepare('UPDATE web_progress SET updated_at = updated_at - ?').run(seconds);
  const push = (progress: string) => kosync('PUT', '/syncs/progress', { document: book, progress, percentage: 0.6, device: 'Liseuse', device_id: 'X' });

  it('rend la position du web à KOReader si elle est sûre, et au module dans tous les cas', async () => {
    expect((await device.call('GET', `/device/positions/${book}`)).body).toEqual({ format: 1, position: null });
    expect((await save(XP)).status).toBe(200);
    expect(await kosync('GET', `/syncs/progress/${book}`)).toMatchObject({ progress: XP, percentage: 0.4, device: 'Web', device_id: 'elzevir-web' });
    expect((await device.call('GET', `/device/positions/${book.toUpperCase()}`)).body).toEqual({
      format: 1,
      position: { percentage: 0.4, text: 'Début de la page', fragment: 2, fragment_progress: 0.25, progress: XP, updated_at: expect.any(Number) as number },
    });
    await save(null);
    expect(await kosync('GET', `/syncs/progress/${book}`)).toEqual({});
    expect((await device.call('GET', `/device/positions/${book}`)).body).toMatchObject({ position: { progress: null, text: 'Début de la page' } });
    // Position enregistrée par une version antérieure.
    await member.request('PUT', `/api/books/${id}/progress`, { json: { percentage: 0.4, locator } });
    expect((await device.call('GET', `/device/positions/${book}`)).body).toMatchObject({ position: { progress: null, text: null, fragment: null } });
  });

  it('ne rend rien si une liseuse a envoyé la sienne depuis', async () => {
    await save(XP);
    age(60);
    await push('/body/DocFragment[3]/body/p[1]/text().0');
    expect((await device.call('GET', `/device/positions/${book}`)).body).toEqual({ format: 1, position: null });
    expect(await kosync('GET', `/syncs/progress/${book}`)).toMatchObject({ device: 'Liseuse', percentage: 0.6 });
  });

  it('garde le début de page de la liseuse, pour la seule position qu’il accompagne', async () => {
    const send = (books: unknown[]) => device.call('PUT', '/device/positions', { format: 1, device_id: deviceId(1), books });
    const unknown = 'f'.repeat(32);
    expect((await send([{ book, progress: XP, percentage: 0.6, text: 'Il était une fois' }, { book: unknown, progress: XP, percentage: 0.1, text: 'x' }])).body).toEqual({
      format: 1, received: 1, ignored: [unknown],
    });
    const read = async () => ((await member.request('GET', `/api/books/${id}/progress`)).body as { device: unknown }).device;
    expect(await read()).toBeNull();
    await push(XP);
    expect(await read()).toMatchObject({ progress: XP, text: 'Il était une fois', percentage: 0.6 });
    await push('/body/DocFragment[9]/body/p/text().0');
    expect(await read()).toMatchObject({ text: null });
    expect((await send([{ book, progress: XP, percentage: 0.6, text: 'x'.repeat(1_001) }])).status).toBe(400);
    expect((await device.call('GET', '/device/positions/abc')).status).toBe(400);
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    expect((await new FakeDevice(context, ADMIN_USER, ADMIN_PASSWORD, 2).call('GET', `/device/positions/${book}`)).body).toEqual({ format: 1, position: null });
  });
});
