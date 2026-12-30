import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { partialMd5File } from '../src/epub/hash.js';
import { AnnotationsRepo } from '../src/repos/annotations.js';
import type { NewBook } from '../src/repos/books.js';
import { DuplicatesRepo } from '../src/repos/duplicates.js';
import { InventoriesRepo } from '../src/repos/inventories.js';
import { ProgressRepo } from '../src/repos/progress.js';
import { ProposalsRepo } from '../src/repos/proposals.js';
import { ReviewsRepo } from '../src/repos/reviews.js';
import { StatisticsRepo } from '../src/repos/statistics.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext, type TestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

let context: TestContext;
let admin: number;
let member: number;
let duplicates: DuplicatesRepo;
let progress: ProgressRepo;
let annotations: AnnotationsRepo;
let statistics: StatisticsRepo;
let inventories: InventoriesRepo;
let count = 0;

async function start(mode: 'private' | 'shared' = 'private') {
  context = await createTestContext({ LIBRARY_MODE: mode, TRUST_PROXY: '1' });
  ({ adminId: admin, memberId: member } = context);
  duplicates = new DuplicatesRepo(context.db, context.books);
  progress = new ProgressRepo(context.db);
  annotations = new AnnotationsRepo(context.db);
  statistics = new StatisticsRepo(context.db, progress);
  inventories = new InventoriesRepo(context.db);
}
afterEach(() => context.close());

const KOBO = { device_id: 'a'.repeat(32), name: 'Kobo', model: 'Kobo' };
const KINDLE = { device_id: 'b'.repeat(32), name: 'Kindle', model: 'Kindle' };
const md5 = (n: number) => n.toString(16).padStart(32, '0');

/** `md5` : empreinte partielle du fichier. */
function add(fields: Partial<NewBook> = {}, owner = admin) {
  count += 1;
  const partial = md5(count + 100_000);
  const book = context.books.createWithHash(owner, {
    title: 'Vingt mille lieues', sort_title: 'Vingt mille lieues', authors: [{ name: 'Jules Verne', file_as: 'Verne, Jules' }], series: null,
    series_index: null, language: null, isbn: null, publisher: null, published_date: null, description: null, file_path: `${count}.epub`,
    file_hash_md5: md5(count), partial_md5: partial, file_size: 1, ...fields,
  });
  return { id: book.id, md5: partial, hash: md5(count) };
}
const groups = (user = admin) => duplicates.list(user).map(({ books }) => books.map(({ id }) => id).sort((a, b) => a - b));
const merge = (keep: { id: number }, other: { id: number }, sameText = false, user = admin) => duplicates.merge(user, keep.id, [{ id: other.id, sameText }]);
const visible = (user: number) => context.books.list(user, { page: 1, perPage: 100 }).items;
const position = (document: string, percentage: number, at: number, user = admin) =>
  progress.record(user, { document, progress: `/body/${at}`, percentage, device: 'Kobo', device_id: '1', updated_at: at });
const inventory = (books: string[], device = KOBO, user = admin) => inventories.replace(user, device.model, device, books, 1_800_000_000);
const highlight = (text: string) => ({ text, note: null, chapter: null, page: null, created_at: '2026-01-02 10:00:00', pos0: null, pos1: null, color: null, drawer: null, id: null });
const send = (book: string, texts: string[], state: number, device = KOBO, user = admin) =>
  annotations.replace(user, device.device_id, [{ book, state: md5(state), annotations: texts.map(highlight) }], state);
const quotes = (user = admin) => annotations.list(user).items.map(({ book_id: id, text }) => [id, text]);
const entry = (id: number) => context.db.prepare<[number], Record<string, unknown>>('SELECT * FROM library_entries WHERE id = ?').get(id)!;

describe('Doublons : détection', () => {
  it('rapproche par identifiant, ISBN 10 ou 13, titre et auteur ; jamais deux tomes', async () => {
    await start();
    const first = add({ title: "L'Île mystérieuse", isbn: '0306406152', uuid: '11111111-1111-4111-8111-111111111111' });
    const sameIsbn = add({ title: 'Autre titre', authors: [], isbn: '978-0-306-40615-7' });
    const sameTitle = add({ title: 'L’ile  mysterieuse !', authors: [{ name: 'Verne, Jules', file_as: 'x' }, { name: 'Autre', file_as: 'Autre' }] });
    const marked = add({ title: 'Renommé', authors: [], found_uuid: '11111111-1111-4111-8111-111111111111' });
    add({ title: "L'Île mystérieuse", authors: [{ name: 'Un autre', file_as: 'autre' }] });
    // Même titre, et même ISBN : celui du coffret.
    add({ title: 'Cycle', series: 'Cycle', series_index: 1, isbn: '9782070360024' });
    add({ title: 'Cycle', series: 'Cycle', series_index: 2, isbn: '9782070360024' });
    expect(groups()).toEqual([[first.id, sameIsbn.id, sameTitle.id, marked.id]]);
    expect(duplicates.list(admin)[0]!.reasons).toEqual(['identifier', 'isbn', 'title']);
  });

  it('signale à part un livre qui n’a en commun que l’ISBN, et compte les livres', async () => {
    await start();
    const isbn = '9782070360024';
    const [a, b] = [add({ title: 'Dune', isbn }), add({ title: 'Dune : roman', isbn, authors: [] })];
    const other = add({ title: 'Le Jardinier de nuit', isbn, authors: [] });
    const volume = add({ title: 'Dune, tome 2', isbn, authors: [] });
    const [group, ...rest] = duplicates.list(admin);
    expect(rest).toEqual([]);
    expect(duplicates.countBooks(admin)).toBe(4);
    const cluster = ({ id }: { id: number }) => group!.clusters.get(id);
    expect(cluster(a)).toBe(cluster(b));
    expect(new Set([a, other, volume].map(cluster)).size).toBe(3);
    // Rapproché aussi par son titre d'un livre du groupe : plus de doute.
    const link = add({ title: 'Le Jardinier de nuit', authors: [] });
    const [again] = duplicates.list(admin);
    expect(again!.clusters.get(link.id)).toBe(again!.clusters.get(other.id));
    expect(again!.clusters.get(link.id)).not.toBe(again!.clusters.get(a.id));
    expect(duplicates.countBooks(member)).toBe(0);
  });

  it('retient « pas des doublons », compte par compte, et ne dit rien des livres des autres', async () => {
    await start();
    const [a, b] = [add(), add()];
    add({}, member);
    expect(groups()).toEqual([[a.id, b.id]]);
    expect(groups(member)).toEqual([]);
    expect(() => duplicates.dismiss(member, [a.id, b.id])).toThrow();
    duplicates.dismiss(admin, [b.id, a.id]);
    expect(groups()).toEqual([]);
    // Un troisième relie les deux : il est proposé avec eux.
    const c = add();
    expect(groups()).toEqual([[a.id, b.id, c.id]]);
  });
});

describe('Doublons : fusion', () => {
  it('réunit ce que l’on sait des deux livres, le plus avancé ou le plus récent l’emportant', async () => {
    await start();
    const [keep, other] = [add(), add()];
    const reviews = new ReviewsRepo(context.db);
    context.books.setStatus(admin, keep.id, 'reading');
    context.books.setStatus(admin, other.id, 'read');
    context.db.prepare('UPDATE library_entries SET finished_at = 1700000000 WHERE id = ?').run(other.id);
    const [both, only] = [context.shelves.create(admin, 'Les deux'), context.shelves.create(admin, 'Un seul')];
    for (const book of [keep, other]) context.shelves.addBook(admin, both.id, book.id);
    context.shelves.addBook(admin, only.id, other.id);
    reviews.save(admin, keep.id, { rating: 2, review: 'Premier avis' }, 10);
    reviews.save(admin, other.id, { rating: 5, review: 'Second avis' }, 20);
    progress.recordWeb(admin, keep.id, { percentage: 0.2, locator: { href: 'a', progression: 0.1, cfi: 'epubcfi(/6/2)' }, updated_at: 50 });
    progress.recordWeb(admin, other.id, { percentage: 0.6, locator: { href: 'z', progression: 0.1, cfi: 'epubcfi(/6/4)' }, updated_at: 40 });
    context.books.setSyncEnabled(admin, other.id, true);
    send(keep.md5, ['un'], 1);
    send(other.md5, ['deux'], 2, KINDLE);

    merge(keep, other);
    expect(visible(admin).map(({ id }) => id)).toEqual([keep.id]);
    expect(context.books.listTrash(admin, 30).map(({ id }) => id)).toEqual([other.id]);
    expect(entry(keep.id)).toMatchObject({ status: 'read', finished_at: 1_700_000_000, rating: 5, sync_enabled: 1 });
    expect(reviews.find(admin, keep.id)).toEqual({ rating: 5, review: 'Second avis\n\nPremier avis' });
    expect(context.shelves.mapShelvesByBookIds(admin, [keep.id]).get(keep.id)).toHaveLength(2);
    // Contenu différent : seul le pourcentage a un sens.
    expect(progress.findWeb(admin, keep.id)).toMatchObject({ percentage: 0.6, locator: { href: '' }, updated_at: 40 });
    expect(quotes().sort()).toEqual([[keep.id, 'deux'], [keep.id, 'un']]);
    expect(groups()).toEqual([]);
  });

  it('ne recule jamais : livre gardé plus avancé', async () => {
    await start();
    const [keep, other] = [add(), add()];
    context.books.setStatus(admin, keep.id, 'read');
    const before = entry(keep.id);
    progress.recordWeb(admin, keep.id, { percentage: 0.9, locator: { href: 'a', progression: 0, cfi: 'epubcfi(/6/2)' }, updated_at: 5 });
    progress.recordWeb(admin, other.id, { percentage: 0.1, locator: { href: 'z', progression: 0, cfi: 'epubcfi(/6/2)' }, updated_at: 9 });
    context.books.setStatus(admin, other.id, 'archived');
    merge(keep, other);
    expect(entry(keep.id)).toMatchObject({ status: 'read', finished_at: before['finished_at'], updated_at: before['updated_at'] });
    expect(progress.findWeb(admin, keep.id)).toMatchObject({ percentage: 0.9, locator: { href: 'a' } });
  });

  it('la liseuse qui garde l’ancien fichier est reconnue, sans qu’une position passe d’un contenu à l’autre', async () => {
    await start();
    const [keep, other] = [add(), add()];
    position(keep.md5, 0.3, 100);
    position(other.md5, 0.5, 200);
    inventory([keep.md5, other.md5]);
    merge(keep, other);

    const received = inventory([keep.md5, other.md5]);
    expect(received).toMatchObject({ unknown: 0, unknownBooks: [], removedBooks: [], bookIds: { [keep.md5]: keep.id, [other.md5]: keep.id } });
    // Chaque fichier retrouve sa position ; le site montre la dernière.
    expect(progress.resolve(admin, keep.md5)).toMatchObject({ percentage: 0.3 });
    expect(progress.resolve(admin, other.md5)).toMatchObject({ percentage: 0.5 });
    expect(progress.latestForBook(admin, keep.id)).toMatchObject({ percentage: 0.5 });
    // La lecture continue dans l'ancien fichier, l'autre liseuse envoyant en même temps : l'état du livre gardé suit.
    position(other.md5, 1, 300);
    position(keep.md5, 0.35, 299);
    expect(entry(keep.id)['status']).toBe('read');
    expect(progress.resolve(admin, keep.md5)).toMatchObject({ percentage: 0.35 });
    // Même après l'effacement de l'autre fiche.
    context.books.purgeEntry(other.id, admin);
    expect(inventory([other.md5]).bookIds).toEqual({ [other.md5]: keep.id });
    expect(progress.resolve(admin, other.md5)).toMatchObject({ percentage: 1 });
  });

  it('même contenu : les positions valent pour les deux fichiers', async () => {
    await start();
    const [keep, other] = [add(), add()];
    position(keep.md5, 0.3, 100);
    position(other.md5, 0.5, 200);
    progress.recordWeb(admin, other.id, { percentage: 0.6, locator: { href: 'z', progression: 0.1, cfi: 'epubcfi(/6/4)' }, updated_at: 40 });
    merge(keep, other, true);
    expect(progress.resolve(admin, keep.md5)).toMatchObject({ document: keep.md5, percentage: 0.5 });
    expect(progress.findWeb(admin, keep.id)).toMatchObject({ locator: { href: 'z' } });
  });

  it('surlignages : rien ne disparaît quand les copies d’une même liseuse se rejoignent puis se séparent', async () => {
    await start();
    const [keep, other] = [add(), add()];
    inventory([keep.md5, other.md5]);
    send(keep.md5, ['un'], 1);
    send(other.md5, ['deux'], 2);
    merge(keep, other);
    // La liseuse réunit désormais ses deux copies en un seul envoi.
    inventory([keep.md5, other.md5]);
    send(keep.md5, ['un', 'deux'], 3);
    expect(quotes().map(([, text]) => text).sort()).toEqual(['deux', 'un']);
    // L'ancienne copie est effacée de la liseuse, avec ses surlignages.
    inventory([keep.md5]);
    send(keep.md5, ['un'], 4);
    expect(quotes().map(([, text]) => text).sort()).toEqual(['deux', 'un']);
  });

  it('temps de lecture : additionné entre copies, jamais entre liseuses', async () => {
    await start();
    const [keep, other] = [add(), add()];
    const read = (book: string, seconds: number, device = KOBO) =>
      statistics.record(admin, device.device_id, [{ book, state: md5(1), days: [{ day: '2026-03-01', seconds, pages: 1 }] }]);
    read(keep.md5, 100);
    read(keep.md5, 100, KINDLE);
    read(other.md5, 50);
    const before = statistics.forYear(admin, 2026).total_seconds;
    merge(keep, other);
    expect(statistics.forYear(admin, 2026)).toMatchObject({ total_seconds: before, books: [{ id: keep.id, seconds: 150 }] });
    expect(statistics.secondsByBook(admin).get(keep.id)).toBe(150);
  });

  it('corrections de la liseuse : réponses gardées, propositions utiles reprises', async () => {
    await start();
    const [keep, other] = [add(), add()];
    const proposals = new ProposalsRepo(context.db);
    proposals.receive(admin, KOBO.device_id, [{ book: other.md5, state: md5(1), fields: { title: 'Proposé', language: 'fr' } }], 1);
    const [language] = proposals.list(admin)[0]!.proposals.filter(({ field }) => field === 'language');
    proposals.ignore(admin, [language!.id]);
    merge(keep, other);
    expect(proposals.list(admin)).toMatchObject([{ book: { id: keep.id }, proposals: [{ field: 'title', after: 'Proposé' }] }]);
    proposals.receive(admin, KINDLE.device_id, [{ book: keep.md5, state: md5(2), fields: { language: 'fr' } }], 2);
    expect(proposals.count(admin)).toBe(1);
  });

  it('envois : une attente suit le livre gardé, sauf vers une liseuse qui a déjà l’ancien fichier', async () => {
    await start();
    const token = (device: typeof KOBO) =>
      Number(
        context.db
          .prepare("INSERT INTO device_tokens (user_id, device_id, name, model, token_sha256, sync_key_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, 0)")
          .run(admin, device.device_id, device.name, device.model, device.name, `s${device.name}`).lastInsertRowid,
      );
    const [kobo, kindle] = [token(KOBO), token(KINDLE)];
    const [keep, other] = [add(), add()];
    inventory([other.md5], KOBO);
    context.books.setSyncEnabled(admin, other.id, true, [kobo, kindle]);
    merge(keep, other);
    expect(context.books.mapSendTargets(admin, [keep.id]).get(keep.id)).toMatchObject([{ id: kindle, pending: true }]);
    expect(entry(keep.id)['sync_enabled']).toBe(1);
    context.books.markSent(admin, keep.id, kindle);
    expect(entry(keep.id)['sync_enabled']).toBe(0);
  });
});

describe('Doublons : comptes', () => {
  it('livre partagé : chaque compte garde ce qu’il en a, sans rien voir de plus', async () => {
    await start();
    const [keep, other] = [add(), add()];
    context.books.setShare(admin, other.id, 'all');
    const seen = visible(member)[0]!;
    context.books.setStatus(member, seen.id, 'reading');
    position(other.md5, 0.4, 100, member);
    send(other.md5, ['du membre'], 1, KINDLE, member);
    inventory([other.md5], KINDLE, member);
    // Le livre reçu n'est pas à lui : il ne peut pas l'écarter.
    const own = add({}, member);
    expect(() => merge(own, { id: seen.id }, false, member)).toThrow(expect.objectContaining({ status: 403 }));

    merge(keep, other);
    const kept = visible(member).find(({ id }) => id !== own.id)!;
    expect(kept.id).not.toBe(seen.id);
    expect(kept).toMatchObject({ status: 'reading', held: false });
    expect(progress.latestForBook(member, kept.id)).toMatchObject({ percentage: 0.4 });
    expect(quotes(member)).toEqual([[kept.id, 'du membre']]);
    expect(inventory([other.md5], KINDLE, member).bookIds).toEqual({ [other.md5]: kept.id });
    // Rien de l'un ne passe à l'autre.
    expect(quotes()).toEqual([]);
    expect(entry(keep.id)['status']).toBe('to_read');
  });

  it('refuse d’écarter un livre qu’un autre compte partage aussi, ou qui n’est plus proposé ; rien ne change alors', async () => {
    await start();
    const [keep, other, third] = [add(), add(), add()];
    const { book_id: bookId } = context.books.findById(admin, other.id)!;
    context.db.prepare("UPDATE library_entries SET held_at = '2026-01-01', shared = 1 WHERE book_id = ? AND user_id = ?").run(bookId, member);
    context.db.prepare("INSERT INTO library_entries (user_id, book_id, held_at, shared) SELECT ?, ?, '2026-01-01', 1 WHERE NOT EXISTS (SELECT 1 FROM library_entries WHERE user_id = ? AND book_id = ?)").run(member, bookId, member, bookId);
    const dump = () => JSON.stringify(['library_entries', 'uploaded_files', 'removals'].map((table) => context.db.prepare(`SELECT * FROM ${table}`).all()));
    const before = dump();
    // Le premier serait fusionné avant l'échec du second.
    expect(() => duplicates.merge(admin, keep.id, [{ id: third.id, sameText: false }, { id: other.id, sameText: false }])).toThrow(
      expect.objectContaining({ status: 403 }),
    );
    expect(dump()).toBe(before);
    const stranger = add({ title: 'Sans rapport' });
    expect(() => merge(keep, stranger)).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => merge(keep, keep)).toThrow(expect.objectContaining({ status: 409 }));
    expect(dump()).not.toContain('"edition":"');
  });

  it('un autre compte qui a ajouté le même fichier garde son livre', async () => {
    await start();
    const [keep, other] = [add(), add()];
    const { book_id: bookId } = context.books.findById(admin, other.id)!;
    context.db.prepare("INSERT INTO library_entries (user_id, book_id, held_at) VALUES (?, ?, '2026-01-01')").run(member, bookId);
    position(other.md5, 0.4, 100, member);
    merge(keep, other);
    const [theirs] = visible(member);
    expect(theirs).toMatchObject({ book_id: bookId });
    expect(progress.latestForBook(member, theirs!.id)).toMatchObject({ percentage: 0.4 });
    expect(inventory([other.md5]).bookIds).toEqual({ [other.md5]: keep.id });
  });

  it('bibliothèque commune : vaut pour tous, et chacun retrouve un livre en mode séparé', async () => {
    await start('shared');
    const keep = add();
    const other = add({}, member);
    const [mine, theirs] = [visible(admin), visible(member)].map((items) => items.find(({ title, id }) => title && id !== keep.id && id !== other.id)!);
    expect(theirs).toBeDefined();
    context.books.setStatus(member, other.id, 'read');
    // Seul l'administrateur peut écarter ce livre-ci et ce livre-là.
    merge(keep, { id: mine!.id });
    expect(visible(member)).toMatchObject([{ id: theirs!.id, status: 'read' }]);
    expect(visible(admin)).toMatchObject([{ id: keep.id, status: 'to_read' }]);
    expect(inventory([other.md5], KOBO, member).bookIds).toEqual({ [other.md5]: theirs!.id });
    context.books.setLibraryMode('private');
    expect(visible(member)).toMatchObject([{ id: theirs!.id }]);
    expect(visible(admin)).toMatchObject([{ id: keep.id }]);
  });

  it('bibliothèque commune : un membre n’écarte pas le livre d’un autre', async () => {
    await start('shared');
    add();
    const mine = add({}, member);
    const theirs = visible(member).find(({ id }) => id !== mine.id)!;
    expect(() => merge(mine, theirs, false, member)).toThrow(expect.objectContaining({ status: 403 }));
  });
});

describe('Doublons : retour en arrière', () => {
  it('restaurer le livre écarté lui rend ses fichiers et ce qui s’y rattache', async () => {
    await start();
    const [keep, other] = [add(), add()];
    context.books.setShare(admin, other.id, 'all');
    position(other.md5, 0.5, 200);
    send(other.md5, ['deux'], 2);
    merge(keep, other);
    context.books.restore(admin, other.id);
    expect(inventory([keep.md5, other.md5]).bookIds).toEqual({ [keep.md5]: keep.id, [other.md5]: other.id });
    expect(quotes()).toEqual([[other.id, 'deux']]);
    expect(progress.latestForBook(admin, keep.id)).toBeUndefined();
    const [, seen] = visible(member);
    expect(inventory([other.md5], KOBO, member).matched).toBe(1);
    expect(seen).toBeDefined();
    expect(context.db.prepare('SELECT COUNT(*) AS n FROM uploaded_files WHERE edition IS NOT NULL').get()).toEqual({ n: 0 });
  });

  it('deux fusions de suite, puis effacement du livre gardé : les fichiers reviennent à celui qui reste', async () => {
    await start();
    const [a, b, c] = [add(), add(), add()];
    merge(b, a);
    merge(c, b);
    expect(inventory([a.md5, b.md5, c.md5]).bookIds).toEqual({ [a.md5]: c.id, [b.md5]: c.id, [c.md5]: c.id });
    context.books.softDelete(admin, c.id);
    context.books.purgeEntry(c.id, admin);
    context.books.restore(admin, b.id);
    context.books.restore(admin, a.id);
    expect(inventory([a.md5, b.md5, c.md5]).bookIds).toEqual({ [a.md5]: a.id, [b.md5]: b.id });
  });

  it('par le site : contenu comparé, ancien fichier renvoyé sans effet, compte supprimé avec transfert', async () => {
    await start();
    const client = new ApiClient(context.baseUrl);
    const other = new ApiClient(context.baseUrl);
    await client.login(ADMIN_USER, ADMIN_PASSWORD);
    await other.login(MEMBER_USER, MEMBER_PASSWORD);
    const base = { title: 'Même livre', creators: ['Ève Petit'], isbn: '', withCover: false };
    const sources = [await buildEpub({ ...base, language: 'fr' }), await buildEpub({ ...base, language: 'en' }), await buildEpub({ ...base, chapterText: 'Autre' })];
    const ids: number[] = [];
    for (const source of sources) ids.push(((await other.upload(source)).body as { id: number }).id);
    const listed = (await other.request('GET', '/api/duplicates')).body as Array<{ reasons: string[]; books: Array<Record<string, unknown>> }>;
    expect(listed).toMatchObject([{ reasons: ['title'], books: [{ can_remove: true, highlights: 0, reading_seconds: 0 }, {}, {}] }]);
    expect(JSON.stringify(listed)).not.toMatch(/book_id|uuid|file_path/);
    expect(new Set(listed[0]!.books.map((book) => book['cluster'])).size).toBe(1);
    expect((await other.request('GET', '/api/duplicates/count')).body).toEqual({ count: 3 });
    expect((await client.request('GET', '/api/duplicates')).body).toEqual([]);
    expect((await client.request('POST', '/api/duplicates/merge', { json: { keep: ids[0], remove: [ids[1]] } })).status).toBe(409);
    expect((await other.request('POST', '/api/duplicates/merge', { json: { keep: ids[0], remove: [ids[1], ids[1]] } })).status).toBe(400);

    const merged = await other.request('POST', '/api/duplicates/merge', { json: { keep: ids[0], remove: [ids[1], ids[2]] } });
    expect(merged).toMatchObject({ status: 200, body: { id: ids[0] } });
    const same = context.db.prepare('SELECT DISTINCT same_text FROM uploaded_files WHERE edition IS NOT NULL ORDER BY 1').all();
    expect(same).toEqual([{ same_text: 0 }, { same_text: 1 }]);
    // L'ancien fichier, envoyé de nouveau : c'est le livre gardé, avant comme après la purge.
    expect(await other.upload(sources[2]!)).toMatchObject({ status: 409, body: { existing_book_id: ids[0] } });
    for (const id of [ids[1]!, ids[2]!]) context.books.purgeEntry(id, member);
    expect(await other.upload(sources[2]!)).toMatchObject({ status: 409, body: { existing_book_id: ids[0] } });
    const file = path.join(context.config.tmpDir, 'x');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, sources[2]!);
    const old = await partialMd5File(file);
    context.users.deleteAccount(admin, member, 'transfer');
    expect(Object.values(inventory([old]).bookIds)).toEqual(visible(admin).map(({ id }) => id));
  });
});
