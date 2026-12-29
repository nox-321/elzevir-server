import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AttemptLimiter } from '../src/auth/bruteforce.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { FakeDevice, deviceId, partialOf } from './helpers/device.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface Mark {
  text: string | null;
  note: string | null;
  color: string;
  drawer: string;
  chapter: string | null;
  pos0: string;
  pos1: string | null;
  created_at: string;
  id?: string;
}
interface Change extends Omit<Mark, 'created_at'> {
  change: string;
  action: 'add' | 'update' | 'delete';
  highlight: string | null;
  created_at?: string | null;
  was: Pick<Mark, 'note' | 'color'>;
  set: Pick<Mark, 'note' | 'color'>;
}
interface Item {
  id: string;
  source: 'site' | 'device';
  text: string | null;
  note: string | null;
  color: string | null;
  can_edit: boolean;
  pos0: string | null;
}

const at = (paragraph: number, end = 9) => ({ pos0: `/body/DocFragment[2]/body/p[${paragraph}]/text().0`, pos1: `/body/DocFragment[2]/body/p[${paragraph}]/text().${end}` });
let clock = 0;
const own = (paragraph: number, extra: Partial<Mark> = {}): Mark => ({
  text: `Passage ${paragraph}`, note: null, color: 'yellow', drawer: 'lighten', chapter: 'Deux', ...at(paragraph),
  created_at: `2026-03-01 21:${String(Math.floor((clock += 1) / 60) % 60).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}`, ...extra,
});

/** Liseuse qui suit le contrat de `docs/COMPANION.md` : un livre, ses surlignages, ce qu'elle a fait depuis la dernière synchronisation. */
class Reader {
  marks: Mark[] = [];
  private list: Change[] = [];
  private results: Array<{ change: string; result: string }> = [];
  readonly done = new Set<string>();

  constructor(
    readonly device: FakeDevice,
    readonly partial: string,
    /** Texte des passages que son fichier contient ; vide : tous. */
    readonly missing: string[] = [],
  ) {}

  get id(): string {
    return deviceId(this.device.n);
  }

  /** `isOpen` : le livre est ouvert, elle peut y appliquer les changements. */
  async sync(isOpen = true): Promise<void> {
    await this.device.inventory([this.partial]);
    if (this.results.length > 0) {
      expect((await this.device.call('POST', '/device/highlights/applied', { format: 1, device_id: this.id, changes: this.results })).status).toBe(200);
      this.results = [];
    }
    const { body } = await this.device.call<{ enabled: boolean; books: Array<{ files: string[]; changes: Change[] }> }>('GET', `/device/highlights?device_id=${this.id}`);
    this.list = body.books.flatMap(({ files, changes }) => (files.includes(this.partial) ? changes : []));
    if (isOpen) this.open();
    await this.send();
  }

  async send(): Promise<void> {
    const annotations = this.marks.map(({ ...mark }) => ({ ...mark, page: '1' }));
    const state = createHash('md5').update(JSON.stringify(annotations)).digest('hex');
    expect((await this.device.call('PUT', '/device/annotations', { format: 1, device_id: this.id, books: [{ book: this.partial, state, annotations }] })).body).toMatchObject({ ignored: [] });
  }

  open(): void {
    for (const item of this.list) {
      expect(this.done.has(item.change), 'jamais deux fois le même changement').toBe(false);
      this.done.add(item.change);
      this.results.push({ change: item.change, result: this.apply(item) });
    }
    this.list = [];
  }

  private apply(item: Change): string {
    const found = this.marks.find(({ id }) => id !== undefined && id === item.highlight) ??
      this.marks.find((mark) => mark.pos0 === item.pos0 && mark.pos1 === item.pos1 && (!item.created_at || item.created_at === mark.created_at));
    if (item.action === 'add') {
      if (this.missing.includes(item.text!)) return 'invalid';
      if (found) return 'exists';
      this.marks.push({ ...own(0), text: item.text, note: item.note, color: item.color, pos0: item.pos0, pos1: item.pos1, id: item.highlight! });
      return 'applied';
    }
    if (!found) return 'missing';
    const is = (value: Pick<Mark, 'note' | 'color'>) => (found.note ?? '') === (value.note ?? '') && found.color === value.color;
    if (item.action === 'update' && is(item.set)) return 'applied';
    if (!is(item.was)) return 'conflict';
    if (item.action === 'delete') this.marks.splice(this.marks.indexOf(found), 1);
    else Object.assign(found, item.set);
    return 'applied';
  }
}

describe('Surlignages du site et des liseuses', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;
  let book: number;
  let one: Reader;

  beforeEach(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' }, { deviceHighlightsLimiter: new AttemptLimiter(5_000), journalLimiters: { annotations: new AttemptLimiter(5_000), statistics: new AttemptLimiter() }, inventoryLimiter: new AttemptLimiter(5_000) });
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    book = ((await admin.upload(await buildEpub({ title: 'Carnet' }), 'l.epub')).body as { id: number }).id;
    one = new Reader(await FakeDevice.pair(context, admin, ADMIN_USER, 1), partialOf(context, book));
  });
  afterEach(() => context.close());

  const url = (id = '') => `/api/books/${book}/highlights${id && `/${id}`}`;
  const body = (paragraph: number, extra: object = {}) => ({
    cfi: `epubcfi(/6/4!/4/${paragraph * 2}/1:0)`, ...at(paragraph), section: 2, fraction: paragraph / 1000, text: `Passage ${paragraph}`, note: null, color: 'yellow', chapter: 'Deux', ...extra,
  });
  const add = async (paragraph: number, extra: object = {}) => {
    const response = await admin.request('POST', url(), { json: body(paragraph, extra) });
    expect(response.status).toBe(201);
    return response.body as Item;
  };
  const list = async (client = admin) => ((await client.request('GET', url())).body as { items: Item[] }).items;
  const shown = async () => (await list()).map(({ text, note, color }) => [text, note, color]);
  const patch = (id: string, json: object) => admin.request('PATCH', url(id), { json });
  const remove = (id: string) => admin.request('DELETE', url(id));
  const onDevice = (reader = one) => reader.marks.map(({ text, note, color }) => [text, note, color]);

  it('ajoute, modifie champ par champ et supprime ; citations, export et compteurs les comptent', async () => {
    const { id } = await add(3, { note: 'Une note' });
    expect((await patch(id, { color: 'blue' })).body).toMatchObject({ items: [{ note: 'Une note', color: 'blue', source: 'site', can_edit: true }] });
    expect((await patch(id, { note: null })).body).toMatchObject({ items: [{ note: null, color: 'blue' }] });
    await patch(id, { note: 'Autre' });
    const quotes = (await admin.request('GET', '/api/annotations?q=autre')).body as { items: object[] };
    expect(quotes.items).toMatchObject([{ id, text: 'Passage 3', note: 'Autre', chapter: 'Deux' }]);
    expect(quotes.items[0]).not.toHaveProperty('cfi');
    expect((await fetch(`${context.baseUrl}/api/annotations/export`, { headers: { cookie: admin.cookie } }).then((r) => r.text()))).toContain('> Passage 3');
    expect((await remove(id)).body).toEqual({ items: [] });
    expect((await remove(id)).status).toBe(404);
    for (const extra of [{ color: 'pink' }, { text: ' ' }, { cfi: 'x' }, { pos1: null }, { pos0: 'javascript:1' }, { inconnu: 1 }]) {
      expect((await admin.request('POST', url(), { json: body(1, extra) })).status, JSON.stringify(extra)).toBe(400);
    }
  });

  it('restent à leur compte, même sur un livre partagé, et suivent le droit de voir le livre', async () => {
    const { id } = await add(1);
    expect((await member.request('GET', url())).status).toBe(404);
    expect((await member.request('POST', url(), { json: body(2) })).status).toBe(404);
    await admin.request('PATCH', `/api/books/${book}/share`, { json: { shared: true } });
    const theirs = ((await member.request('GET', '/api/books')).body as { items: Array<{ id: number }> }).items[0]!.id;
    const path = `/api/books/${theirs}/highlights`;
    expect((await member.request('GET', path)).body).toEqual({ items: [] });
    expect((await member.request('PATCH', `${path}/${id}`, { json: { color: 'red' } })).status).toBe(404);
    expect((await member.request('DELETE', `${path}/${id}`)).status).toBe(404);
    expect((await member.request('POST', path, { json: body(2) })).status).toBe(201);
    const device = await FakeDevice.pair(context, member, MEMBER_USER, 7);
    await device.inventory([one.partial]);
    const { body: answer } = await device.call<{ books: Array<{ changes: Change[] }> }>('GET', '/device/highlights');
    expect(answer.books.flatMap(({ changes }) => changes.map(({ text }) => text))).toEqual(['Passage 2']);
    await admin.request('PATCH', `/api/books/${book}/share`, { json: { shared: false } });
    expect((await member.request('GET', path)).status).toBe(404);
    expect((await device.call('GET', '/device/highlights')).body).toEqual({ format: 1, enabled: true, books: [] });
    expect((await member.request('GET', '/api/annotations')).body).toMatchObject({ total: 0 });
  });

  it('vont sur la liseuse, y changent et y disparaissent, sans doublon à l’affichage', async () => {
    const { id } = await add(1, { note: 'A' });
    one.marks = [own(5)];
    await one.sync(false);
    expect(onDevice()).toHaveLength(1);
    await one.sync();
    expect(onDevice()).toEqual([['Passage 5', null, 'yellow'], ['Passage 1', 'A', 'yellow']]);
    expect(await shown()).toHaveLength(2);
    await patch(id, { note: 'B', color: 'blue' });
    await one.sync();
    expect(onDevice()[1]).toEqual(['Passage 1', 'B', 'blue']);
    await one.sync();
    await remove(id);
    expect(await shown()).toEqual([['Passage 5', null, 'yellow']]);
    await one.sync();
    expect(onDevice()).toEqual([['Passage 5', null, 'yellow']]);
    await one.sync();
    expect(context.db.prepare('SELECT COUNT(*) AS n FROM site_highlights').get()).toEqual({ n: 0 });
  });

  it('la version de la liseuse l’emporte si elle a changé depuis ; supprimé sur elle, il reste sur le site sans y retourner', async () => {
    const { id } = await add(1);
    await one.sync();
    await one.sync();
    await patch(id, { note: 'Site' });
    one.marks[0]!.note = 'Liseuse';
    await one.sync();
    await one.sync();
    expect(await shown()).toEqual([['Passage 1', 'Liseuse', 'yellow']]);
    expect(onDevice()).toEqual([['Passage 1', 'Liseuse', 'yellow']]);
    // Supprimé sur le site, modifié entre-temps sur la liseuse : il revient.
    await remove(id);
    one.marks[0]!.color = 'red';
    await one.sync();
    await one.sync();
    expect([await shown(), onDevice()]).toEqual([[['Passage 1', 'Liseuse', 'red']], [['Passage 1', 'Liseuse', 'red']]]);

    one.marks = [];
    await one.sync();
    await one.sync();
    expect([await shown(), onDevice()]).toEqual([[['Passage 1', 'Liseuse', 'red']], []]);
    // Une autre liseuse le reçoit, elle.
    const two = new Reader(await FakeDevice.pair(context, admin, ADMIN_USER, 2), one.partial);
    await two.sync();
    expect(onDevice(two)).toHaveLength(1);
  });

  it('un surlignage de la liseuse se corrige et se supprime depuis le site ; elle reste maîtresse s’il a changé', async () => {
    one.marks = [own(1), own(2), own(3, { note: 'Avant' })];
    await one.sync();
    const [a, b, c] = await list();
    await patch(a!.id, { note: 'Du site' });
    await remove(b!.id);
    await patch(c!.id, { note: 'Du site' });
    // Visible tout de suite, avant toute synchronisation, et après un envoi inchangé.
    const expected = [['Passage 1', 'Du site', 'yellow'], ['Passage 3', 'Du site', 'yellow']];
    expect(await shown()).toEqual(expected);
    await one.send();
    expect(await shown()).toEqual(expected);
    one.marks[2]!.note = 'De la liseuse';
    await one.sync();
    expect(onDevice()).toEqual([['Passage 1', 'Du site', 'yellow'], ['Passage 3', 'De la liseuse', 'yellow']]);
    await one.sync();
    expect(await shown()).toEqual(onDevice());
    expect(context.db.prepare('SELECT COUNT(*) AS n FROM annotation_edits').get()).toEqual({ n: 0 });
  });

  it('corrigé deux fois alors que la liseuse n’a pas encore rapporté la première : la seconde passe', async () => {
    one.marks = [own(1)];
    const { id: site } = await add(2);
    await one.sync();
    await one.sync();
    const [mine] = await list();
    for (const id of [mine!.id, site]) await patch(id, { note: 'Un' });
    await one.sync(false);
    one.open();
    for (const id of [mine!.id, site]) await patch(id, { note: 'Deux' });
    await one.sync();
    await one.sync();
    expect(onDevice().map(([, note]) => note)).toEqual(['Deux', 'Deux']);
    expect((await list()).map(({ note }) => note)).toEqual(['Deux', 'Deux']);
  });

  it('même passage des deux côtés : un seul, et la note du site complète celle de la liseuse', async () => {
    one.marks = [own(1), own(2, { note: 'Liseuse' })];
    await add(1, { note: 'Site', color: 'blue' });
    await add(2, { note: 'Site' });
    for (let i = 0; i < 3; i += 1) await one.sync();
    expect(onDevice()).toEqual([['Passage 1', 'Site', 'yellow'], ['Passage 2', 'Liseuse', 'yellow']]);
    expect(await shown()).toEqual(onDevice());
  });

  it('introuvable dans le fichier : plus jamais proposé à cette liseuse ; sans position sûre, jamais envoyé', async () => {
    const picky = new Reader(one.device, one.partial, ['Passage 1']);
    await add(1);
    await add(2, { pos0: null, pos1: null });
    await picky.sync();
    await picky.sync();
    await picky.sync();
    expect(picky.done.size).toBe(1);
    expect(picky.marks).toEqual([]);
    expect(await list()).toHaveLength(2);
  });

  it('livre retiré de la liseuse puis remis : rien ne se perd, et ses surlignages y retournent', async () => {
    one.marks = [own(1), own(2)];
    await add(3, { note: 'Site' });
    await one.sync();
    await one.sync();
    const items = await list();
    await patch(items[0]!.id, { note: 'Corrigé' });
    await remove(items[1]!.id);
    await one.device.inventory([]);
    const expected = [['Passage 1', 'Corrigé', 'yellow'], ['Passage 3', 'Site', 'yellow']];
    expect(await shown()).toEqual(expected);
    one.marks = [];
    await one.sync();
    await one.sync();
    expect(onDevice()).toEqual([['Passage 3', 'Site', 'yellow']]);
    expect(await shown()).toEqual(expected);
  });

  it('un ancien module n’envoie pas les positions : ses surlignages s’affichent mais ne se modifient pas', async () => {
    await one.device.inventory([one.partial]);
    const annotations = [{ text: 'Ancien', note: null, chapter: null, page: '1', created_at: '2026-01-01 10:00:00' }];
    await one.device.call('PUT', '/device/annotations', { format: 1, device_id: one.id, books: [{ book: one.partial, state: '0'.repeat(32), annotations }] });
    const [item] = await list();
    expect(item).toMatchObject({ text: 'Ancien', can_edit: false, pos0: null });
    expect((await patch(item!.id, { note: 'x' })).status).toBe(409);
    expect((await remove(item!.id)).status).toBe(409);
  });

  it('se coupe par un réglage ; refuse une demande mal faite', async () => {
    await add(1);
    await one.device.inventory([one.partial]);
    expect((await admin.request('PATCH', '/api/auth/me', { json: { highlights_to_device: false } })).status).toBe(200);
    expect((await one.device.call('GET', '/device/highlights')).body).toEqual({ format: 1, enabled: false, books: [] });
    await admin.request('PATCH', '/api/auth/me', { json: { highlights_to_device: true } });
    const { body: answer } = await one.device.call<{ books: object[] }>('GET', '/device/highlights');
    expect(answer.books).toMatchObject([{ files: [one.partial], changes: [{ action: 'add', ...at(1), text: 'Passage 1', made_at: expect.any(Number) as unknown }] }]);
    const password = new FakeDevice(context, ADMIN_USER, ADMIN_PASSWORD, 1);
    expect((await password.call('GET', '/device/highlights')).status).toBe(400);
    expect((await password.call('GET', '/device/highlights?device_id=zz')).status).toBe(400);
    expect((await password.call<{ books: object[] }>('GET', `/device/highlights?device_id=${deviceId(1).toUpperCase()}`)).body.books).toHaveLength(1);
    expect((await one.device.call('POST', '/device/highlights/applied', { format: 1, changes: [{ change: 'inconnu', result: 'applied' }] })).body).toEqual({ format: 1, received: 1 });
    expect((await one.device.call('POST', '/device/highlights/applied', { format: 1, changes: [{ change: 'x', result: 'peut-être' }] })).status).toBe(400);
    expect((await one.device.call('GET', '/device/info')).body).toMatchObject({ features: expect.arrayContaining(['highlights']) as unknown });
  });

  it('doublons fusionnés : les surlignages passent au livre gardé', async () => {
    await add(1, { note: 'Site' });
    const other = ((await admin.upload(await buildEpub({ title: 'Carnet', chapterText: 'autre' }), 'd.epub')).body as { id: number }).id;
    expect((await admin.request('POST', '/api/duplicates/merge', { json: { keep: other, remove: [book] } })).status).toBe(200);
    expect((await admin.request('GET', `/api/books/${other}/highlights`)).body).toMatchObject({ items: [{ text: 'Passage 1', note: 'Site', cfi: null, pos0: null }] });
  });

  it('au hasard, avec deux liseuses : rien ne se perd, rien ne se double, et tout finit pareil partout', async () => {
    let seed = 20_261_228;
    const random = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * n);
    };
    const two = new Reader(await FakeDevice.pair(context, admin, ADMIN_USER, 2), one.partial);
    const readers = [one, two];
    /** Notes écrites sur une liseuse : la dernière de chaque surlignage ne doit jamais disparaître de cette liseuse. */
    let step = 0;
    for (; step < 160; step += 1) {
      const reader = readers[random(2)]!;
      const mark = reader.marks[random(Math.max(1, reader.marks.length))];
      const items = await list();
      const item = items[random(Math.max(1, items.length))];
      const before = onDevice(reader).map((value) => JSON.stringify(value));
      switch (random(9)) {
        case 0: await add(step + 1, random(2) ? { note: `s${step}` } : {}); break;
        case 1: if (item) await patch(item.id, random(2) ? { note: `s${step}` } : { color: ['red', 'blue', 'green'][random(3)] }); break;
        case 2: if (item) await remove(item.id); break;
        case 3: reader.marks.push(own(step + 1)); break;
        case 4: if (mark) mark.note = `l${step}`; break;
        case 5: if (mark) reader.marks.splice(reader.marks.indexOf(mark), 1); break;
        case 6: await reader.send(); expect(onDevice(reader).map((value) => JSON.stringify(value))).toEqual(before); break;
        default: await reader.sync(random(3) > 0);
      }
      const places = (await list()).map(({ pos0 }) => pos0);
      expect(new Set(places).size, `doublon à l’étape ${step}`).toBe(places.length);
      for (const { marks } of readers) expect(new Set(marks.map(({ pos0 }) => pos0)).size).toBe(marks.length);
    }
    for (let i = 0; i < 4; i += 1) for (const reader of readers) await reader.sync();
    const site = new Map((await list()).map((item) => [item.pos0, [item.text, item.note, item.color]]));
    for (const { marks } of readers) for (const mark of marks) expect(site.get(mark.pos0)).toEqual([mark.text, mark.note, mark.color]);
    for (const table of ['annotation_edits', 'highlight_offers']) expect(context.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
  }, 60_000);
});
