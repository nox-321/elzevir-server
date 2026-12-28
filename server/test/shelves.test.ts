import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  ApiClient,
  MEMBER_PASSWORD,
  MEMBER_USER,
  createTestContext,
  type TestContext,
} from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface ShelfJson {
  id: number;
  name: string;
  position: number;
  book_count: number;
}

interface BookJson {
  id: number;
  title: string;
  status: string;
  series: string | null;
  shelves: Array<{ id: number; name: string }>;
}

interface ListJson {
  items: BookJson[];
  total: number;
  page: number;
  perPage: number;
}

interface SeriesJson {
  series: string;
  count: number;
}

describe('Étagères, séries et filtres', () => {
  let context: TestContext;
  let admin: ApiClient;
  let member: ApiClient;

  beforeAll(async () => {
    context = await createTestContext();
    admin = new ApiClient(context.baseUrl);
    member = new ApiClient(context.baseUrl);
    expect((await admin.login(ADMIN_USER, ADMIN_PASSWORD)).status).toBe(200);
    expect((await member.login(MEMBER_USER, MEMBER_PASSWORD)).status).toBe(200);
  });

  afterAll(async () => {
    await context.close();
  });

  it('crée, valide, refuse les doublons (409), renomme et supprime une étagère sans toucher aux livres', async () => {
    // Validation nom vide et > 60 car.
    expect((await admin.request('POST', '/api/shelves', { json: { name: '   ' } })).status).toBe(400);
    expect((await admin.request('POST', '/api/shelves', { json: { name: 'a'.repeat(61) } })).status).toBe(400);

    const firstRes = await admin.request('POST', '/api/shelves', { json: { name: 'Science-Fiction' } });
    expect(firstRes.status).toBe(201);
    const first = firstRes.body as ShelfJson;
    expect(first).toMatchObject({ name: 'Science-Fiction', position: 0, book_count: 0 });

    const secondRes = await admin.request('POST', '/api/shelves', { json: { name: 'Favoris' } });
    expect(secondRes.status).toBe(201);
    const second = secondRes.body as ShelfJson;
    expect(second.position).toBe(first.position + 1);

    // Doublon même user (exact et insensible à la casse) → 409
    expect((await admin.request('POST', '/api/shelves', { json: { name: 'Science-Fiction' } })).status).toBe(409);
    expect((await admin.request('POST', '/api/shelves', { json: { name: 'science-fiction' } })).status).toBe(409);

    // Un autre compte peut utiliser le même nom
    const memberShelf = await member.request('POST', '/api/shelves', { json: { name: 'Science-Fiction' } });
    expect(memberShelf.status).toBe(201);

    // Renommage + conflit 409 + réordonnancement de position
    expect((await admin.request('PATCH', `/api/shelves/${second.id}`, { json: { name: 'Science-Fiction' } })).status).toBe(409);
    const renamed = await admin.request('PATCH', `/api/shelves/${second.id}`, {
      json: { name: 'Coups de cœur', position: 0 },
    });
    expect(renamed.status).toBe(200);
    expect((renamed.body as ShelfJson).name).toBe('Coups de cœur');

    // Upload d'un livre, ajout à l'étagère, puis suppression de l'étagère → le livre survit
    const upload = await admin.upload(await buildEpub({ title: 'Survivant', chapterText: 'shelf-survive' }), 'surv.epub');
    expect(upload.status).toBe(201);
    const book = upload.body as BookJson;

    expect((await admin.request('POST', `/api/shelves/${second.id}/books`, { json: { book_id: book.id } })).status).toBe(204);
    expect((await admin.request('DELETE', `/api/shelves/${second.id}`)).status).toBe(204);

    // Le livre existe toujours, l'étagère a disparu
    expect((await admin.request('GET', `/api/books/${book.id}`)).status).toBe(200);
    expect((await admin.request('GET', `/api/shelves/${second.id}/books`)).status).toBe(404);
    const linksLeft = context.db.prepare<[number], { c: number }>('SELECT COUNT(*) AS c FROM shelf_books WHERE shelf_id = ?').get(second.id);
    expect(linksLeft?.c).toBe(0);
  });

  it("ajoute, retire, réordonne (PUT /order) et filtre par shelf_id avec shelves[] sans N+1", async () => {
    const shelfA = (await admin.request('POST', '/api/shelves', { json: { name: 'À lire vite' } })).body as ShelfJson;
    const shelfB = (await admin.request('POST', '/api/shelves', { json: { name: 'Classiques' } })).body as ShelfJson;

    const b1 = (await admin.upload(await buildEpub({ title: 'Alpha', chapterText: 'order-1' }), 'a.epub')).body as BookJson;
    const b2 = (await admin.upload(await buildEpub({ title: 'Bêta', chapterText: 'order-2' }), 'b.epub')).body as BookJson;
    const b3 = (await admin.upload(await buildEpub({ title: 'Gamma', chapterText: 'order-3' }), 'c.epub')).body as BookJson;

    // Ajout (y compris idempotence)
    expect((await admin.request('POST', `/api/shelves/${shelfA.id}/books`, { json: { book_id: b1.id } })).status).toBe(204);
    expect((await admin.request('POST', `/api/shelves/${shelfA.id}/books`, { json: { book_id: b1.id } })).status).toBe(204);
    expect((await admin.request('POST', `/api/shelves/${shelfA.id}/books`, { json: { book_id: b2.id } })).status).toBe(204);
    expect((await admin.request('POST', `/api/shelves/${shelfA.id}/books`, { json: { book_id: b3.id } })).status).toBe(204);
    expect((await admin.request('POST', `/api/shelves/${shelfB.id}/books`, { json: { book_id: b2.id } })).status).toBe(204);

    // Ordre initial
    const initial = (await admin.request('GET', `/api/shelves/${shelfA.id}/books`)).body as BookJson[];
    expect(initial.map((book) => book.id)).toEqual([b1.id, b2.id, b3.id]);

    // Réordonnancement en transaction
    const reorder = await admin.request('PUT', `/api/shelves/${shelfA.id}/order`, {
      json: { book_ids: [b3.id, b1.id, b2.id] },
    });
    expect(reorder.status).toBe(204);

    const reordered = (await admin.request('GET', `/api/shelves/${shelfA.id}/books`)).body as BookJson[];
    expect(reordered.map((book) => book.id)).toEqual([b3.id, b1.id, b2.id]);

    // GET /api/books?shelf_id= suit l'ordre de shelf_books.position et renvoie shelves[]
    const filtered = (await admin.request('GET', `/api/books?shelf_id=${shelfA.id}`)).body as ListJson;
    expect(filtered.total).toBe(3);
    expect(filtered.items.map((book) => book.id)).toEqual([b3.id, b1.id, b2.id]);
    const b2InList = filtered.items.find((book) => book.id === b2.id);
    expect(b2InList?.shelves.map((s) => s.name)).toEqual(['À lire vite', 'Classiques']);

    // Validation PUT /order : doublons → 400, livre absent de l'étagère → 404
    expect((await admin.request('PUT', `/api/shelves/${shelfA.id}/order`, { json: { book_ids: [b1.id, b1.id] } })).status).toBe(400);
    expect((await admin.request('PUT', `/api/shelves/${shelfB.id}/order`, { json: { book_ids: [b1.id] } })).status).toBe(404);

    // Soft delete : le livre disparaît de l'étagère mais revient à la restauration
    expect((await admin.request('DELETE', `/api/books/${b1.id}`)).status).toBe(204);
    const afterDelete = (await admin.request('GET', `/api/shelves/${shelfA.id}/books`)).body as BookJson[];
    expect(afterDelete.map((book) => book.id)).toEqual([b3.id, b2.id]);
    const shelvesAfterDelete = (await admin.request('GET', '/api/shelves')).body as ShelfJson[];
    expect(shelvesAfterDelete.find((s) => s.id === shelfA.id)?.book_count).toBe(2);

    expect((await admin.request('POST', `/api/books/${b1.id}/restore`)).status).toBe(200);
    const afterRestore = (await admin.request('GET', `/api/shelves/${shelfA.id}/books`)).body as BookJson[];
    expect(afterRestore.map((book) => book.id)).toEqual([b3.id, b1.id, b2.id]);

    // Retrait d'un livre de l'étagère
    expect((await admin.request('DELETE', `/api/shelves/${shelfA.id}/books/${b3.id}`)).status).toBe(204);
    const afterRemove = (await admin.request('GET', `/api/shelves/${shelfA.id}/books`)).body as BookJson[];
    expect(afterRemove.map((book) => book.id)).toEqual([b1.id, b2.id]);
  });

  it("isole strictement les étagères et séries entre comptes", async () => {
    const adminShelf = (await admin.request('POST', '/api/shelves', { json: { name: 'Privée Admin' } })).body as ShelfJson;
    const adminBook = (await admin.upload(await buildEpub({ title: 'Secret Admin', series: { name: 'Cycle Admin', index: 1 }, chapterText: 'iso-a' }), 'ia.epub')).body as BookJson;
    const memberBook = (await member.upload(await buildEpub({ title: 'Secret Membre', series: { name: 'Cycle Membre', index: 1 }, chapterText: 'iso-m' }), 'im.epub')).body as BookJson;
    const memberShelf = (await member.request('POST', '/api/shelves', { json: { name: 'Privée Membre' } })).body as ShelfJson;

    expect((await admin.request('POST', `/api/shelves/${adminShelf.id}/books`, { json: { book_id: adminBook.id } })).status).toBe(204);

    // Le membre ne voit pas l'étagère d'admin
    const memberShelves = (await member.request('GET', '/api/shelves')).body as ShelfJson[];
    expect(memberShelves.map((s) => s.id)).not.toContain(adminShelf.id);

    // Toutes les opérations sur l'étagère d'admin renvoient 404 pour member
    expect((await member.request('PATCH', `/api/shelves/${adminShelf.id}`, { json: { name: 'Piraté' } })).status).toBe(404);
    expect((await member.request('DELETE', `/api/shelves/${adminShelf.id}`)).status).toBe(404);
    expect((await member.request('GET', `/api/shelves/${adminShelf.id}/books`)).status).toBe(404);
    expect((await member.request('POST', `/api/shelves/${adminShelf.id}/books`, { json: { book_id: memberBook.id } })).status).toBe(404);
    expect((await member.request('DELETE', `/api/shelves/${adminShelf.id}/books/${adminBook.id}`)).status).toBe(404);
    expect((await member.request('PUT', `/api/shelves/${adminShelf.id}/order`, { json: { book_ids: [adminBook.id] } })).status).toBe(404);

    // Impossible d'ajouter le livre d'admin dans l'étagère du membre
    expect((await member.request('POST', `/api/shelves/${memberShelf.id}/books`, { json: { book_id: adminBook.id } })).status).toBe(404);

    // Filtrer GET /api/books?shelf_id=<étagère d'admin> renvoie 0 livre au membre
    const leakCheck = (await member.request('GET', `/api/books?shelf_id=${adminShelf.id}`)).body as ListJson;
    expect(leakCheck.total).toBe(0);

    // GET /api/series est cloisonné par utilisateur
    const memberSeries = (await member.request('GET', '/api/series')).body as SeriesJson[];
    expect(memberSeries.map((s) => s.series)).toContain('Cycle Membre');
    expect(memberSeries.map((s) => s.series)).not.toContain('Cycle Admin');
  });

  it('liste GET /api/series triées par ordre alphabétique hors corbeille et préserve ?status= et ?q=', async () => {
    const isolated = await createTestContext();
    try {
      const client = new ApiClient(isolated.baseUrl);
      await client.login(ADMIN_USER, ADMIN_PASSWORD);

      const z1 = (await client.upload(await buildEpub({ title: 'Zéro un', creators: ['Lina Auteure'], series: { name: 'Zéta', index: 1 }, chapterText: 'ser-1' }), 'z1.epub')).body as BookJson;
      const a1 = (await client.upload(await buildEpub({ title: 'Un soleil', creators: ['Lina Auteure'], series: { name: 'Alpha', index: 1 }, chapterText: 'ser-2' }), 'a1.epub')).body as BookJson;
      const a2 = (await client.upload(await buildEpub({ title: 'Deux soleils', creators: ['Lina Auteure'], series: { name: 'Alpha', index: 2 }, chapterText: 'ser-3' }), 'a2.epub')).body as BookJson;

      expect((await client.request('PATCH', `/api/books/${a1.id}/status`, { json: { status: 'reading' } })).status).toBe(200);
      expect((await client.request('DELETE', `/api/books/${z1.id}`)).status).toBe(204);

      // Zéta est en corbeille → exclue de GET /api/series
      const series = (await client.request('GET', '/api/series')).body as SeriesJson[];
      expect(series).toEqual([{ series: 'Alpha', count: 2, missing: [], ignored: false }]);

      // Non-régression ?status=reading et ?q=
      const reading = (await client.request('GET', '/api/books?status=reading')).body as ListJson;
      expect(reading.total).toBe(1);
      expect(reading.items[0]?.id).toBe(a1.id);

      const searched = (await client.request('GET', '/api/books?q=Deux%20soleils')).body as ListJson;
      expect(searched.total).toBe(1);
      expect(searched.items[0]?.id).toBe(a2.id);
    } finally {
      await isolated.close();
    }
  });
});
