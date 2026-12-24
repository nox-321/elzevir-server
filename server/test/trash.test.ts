import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';
import { purgeBook, purgeExpiredBooks } from '../src/trash.js';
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

interface BookJson {
  id: number;
  title: string;
}

interface TrashJson {
  id: number;
  title: string;
  authors: Array<{ name: string; file_as: string }>;
  deleted_at: string;
  purge_at: string;
}

describe('Corbeille et purge', () => {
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

  it('soft delete → absent de /books, présent dans /trash → restauration → retour dans /books', async () => {
    const book = (await admin.upload(await buildEpub({ title: 'À restaurer', chapterText: 'trash-restore' }), 'r.epub')).body as BookJson;

    expect((await admin.request('DELETE', `/api/books/${book.id}`)).status).toBe(204);

    const active = (await admin.request('GET', '/api/books')).body as { items: BookJson[] };
    expect(active.items.map((item) => item.id)).not.toContain(book.id);

    const trash = (await admin.request('GET', '/api/trash')).body as TrashJson[];
    const entry = trash.find((item) => item.id === book.id);
    expect(entry).toBeDefined();
    expect(entry?.title).toBe('À restaurer');
    expect(entry?.deleted_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(entry?.purge_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(entry!.purge_at > entry!.deleted_at).toBe(true);

    // Restauration depuis la corbeille
    expect((await admin.request('POST', `/api/books/${book.id}/restore`)).status).toBe(200);

    const trashAfter = (await admin.request('GET', '/api/trash')).body as TrashJson[];
    expect(trashAfter.map((item) => item.id)).not.toContain(book.id);

    const activeAfter = (await admin.request('GET', '/api/books')).body as { items: BookJson[] };
    expect(activeAfter.items.map((item) => item.id)).toContain(book.id);
  });

  it('purge définitive (admin uniquement) : supprime fichiers + ligne + cascades, et double purge sans erreur', async () => {
    const book = (await admin.upload(await buildEpub({ title: 'À purger', withCover: true, chapterText: 'trash-purge' }), 'p.epub')).body as BookJson;
    const shelf = (await admin.request('POST', '/api/shelves', { json: { name: 'Étagère purge' } })).body as { id: number };
    expect((await admin.request('POST', `/api/shelves/${shelf.id}/books`, { json: { book_id: book.id } })).status).toBe(204);

    const rowBefore = context.books.findById(context.adminId, book.id);
    expect(rowBefore).toBeDefined();
    const epubFile = path.join(context.config.booksDir, rowBefore!.file_path);
    const coverFile = rowBefore!.cover_path ? path.join(context.config.coversDir, rowBefore!.cover_path) : null;
    expect(existsSync(epubFile)).toBe(true);
    expect(coverFile && existsSync(coverFile)).toBe(true);

    // Un membre ne peut jamais purger (403)
    expect((await member.request('DELETE', `/api/trash/${book.id}`)).status).toBe(403);
    expect((await member.request('POST', '/api/trash/purge')).status).toBe(403);

    // Impossible de purger un livre encore actif (pas dans la corbeille)
    expect((await admin.request('DELETE', `/api/trash/${book.id}`)).status).toBe(409);

    // Mise en corbeille puis purge définitive
    expect((await admin.request('DELETE', `/api/books/${book.id}`)).status).toBe(204);
    expect((await admin.request('DELETE', `/api/trash/${book.id}`)).status).toBe(204);

    // Fichiers et lignes (y compris cascades) supprimés
    expect(existsSync(epubFile)).toBe(false);
    expect(coverFile && existsSync(coverFile)).toBe(false);
    expect(context.books.findById(context.adminId, book.id, { includeDeleted: true })).toBeUndefined();
    const hashCount = context.db.prepare<[number], { c: number }>('SELECT COUNT(*) AS c FROM document_hashes WHERE book_id = ?').get(book.id);
    const shelfLinkCount = context.db.prepare<[number], { c: number }>('SELECT COUNT(*) AS c FROM shelf_books WHERE book_id = ?').get(book.id);
    expect(hashCount?.c).toBe(0);
    expect(shelfLinkCount?.c).toBe(0);

    // Double purge idempotente : aucune erreur ni côté HTTP ni côté fonction
    expect((await admin.request('DELETE', `/api/trash/${book.id}`)).status).toBe(204);
    const secondPurge = await purgeBook(
      { books: context.books, booksDir: context.config.booksDir, coversDir: context.config.coversDir },
      { id: book.id, ownerId: context.adminId },
    );
    expect(secondPurge).toBe(false);
  });

  it('isole la corbeille entre comptes', async () => {
    const memberBook = (await member.upload(await buildEpub({ title: 'Corbeille membre', chapterText: 'trash-iso-m' }), 'tm.epub')).body as BookJson;
    expect((await member.request('DELETE', `/api/books/${memberBook.id}`)).status).toBe(204);

    // Admin ne voit pas la corbeille du membre
    const adminTrash = (await admin.request('GET', '/api/trash')).body as TrashJson[];
    expect(adminTrash.map((item) => item.id)).not.toContain(memberBook.id);

    // Admin ne peut ni restaurer ni supprimer individuellement le livre du membre via /api/trash/:id
    expect((await admin.request('POST', `/api/books/${memberBook.id}/restore`)).status).toBe(404);
    expect((await admin.request('DELETE', `/api/trash/${memberBook.id}`)).status).toBe(204);

    // Le livre du membre est toujours dans sa corbeille
    const memberTrash = (await member.request('GET', '/api/trash')).body as TrashJson[];
    expect(memberTrash.map((item) => item.id)).toContain(memberBook.id);
  });

  it('purge automatiquement selon TRASH_RETENTION_DAYS=1 (supprimé il y a 2 j purgé, supprimé aujourd hui conservé)', async () => {
    const retentionCtx = await createTestContext({ TRASH_RETENTION_DAYS: '1' });
    try {
      expect(retentionCtx.config.trashRetentionDays).toBe(1);
      const client = new ApiClient(retentionCtx.baseUrl);
      await client.login(ADMIN_USER, ADMIN_PASSWORD);

      const oldBook = (await client.upload(await buildEpub({ title: 'Ancien', withCover: true, chapterText: 'ret-old' }), 'old.epub')).body as BookJson;
      const freshBook = (await client.upload(await buildEpub({ title: 'Récent', withCover: true, chapterText: 'ret-fresh' }), 'fresh.epub')).body as BookJson;

      const oldRow = retentionCtx.books.findById(retentionCtx.adminId, oldBook.id)!;
      const freshRow = retentionCtx.books.findById(retentionCtx.adminId, freshBook.id)!;
      const oldEpubPath = path.join(retentionCtx.config.booksDir, oldRow.file_path);
      const freshEpubPath = path.join(retentionCtx.config.booksDir, freshRow.file_path);

      // Mettre les deux en corbeille, puis antidater le premier à -2 jours
      expect((await client.request('DELETE', `/api/books/${oldBook.id}`)).status).toBe(204);
      expect((await client.request('DELETE', `/api/books/${freshBook.id}`)).status).toBe(204);
      retentionCtx.db
        .prepare("UPDATE library_entries SET deleted_at = datetime('now', '-2 days') WHERE id = ?")
        .run(oldBook.id);

      const purgedCount = await purgeExpiredBooks(
        { books: retentionCtx.books, booksDir: retentionCtx.config.booksDir, coversDir: retentionCtx.config.coversDir },
        retentionCtx.config.trashRetentionDays,
      );
      expect(purgedCount).toBe(1);

      expect(existsSync(oldEpubPath)).toBe(false);
      expect(retentionCtx.books.findById(retentionCtx.adminId, oldBook.id, { includeDeleted: true })).toBeUndefined();

      expect(existsSync(freshEpubPath)).toBe(true);
      expect(retentionCtx.books.findById(retentionCtx.adminId, freshBook.id, { includeDeleted: true })).toBeDefined();

      // Route POST /api/trash/purge : aucune autre entrée échue
      const manualPurge = await client.request('POST', '/api/trash/purge');
      expect(manualPurge.status).toBe(200);
      expect(manualPurge.body).toEqual({ purged: 0 });
    } finally {
      await retentionCtx.close();
    }
  });

  it('valide TRASH_RETENTION_DAYS dans loadConfig (défaut 30, bornes 1-365)', () => {
    expect(loadConfig({} as NodeJS.ProcessEnv).trashRetentionDays).toBe(30);
    expect(loadConfig({ TRASH_RETENTION_DAYS: '1' } as NodeJS.ProcessEnv).trashRetentionDays).toBe(1);
    expect(loadConfig({ TRASH_RETENTION_DAYS: '365' } as NodeJS.ProcessEnv).trashRetentionDays).toBe(365);
    expect(() => loadConfig({ TRASH_RETENTION_DAYS: '0' } as NodeJS.ProcessEnv)).toThrow(ConfigError);
    expect(() => loadConfig({ TRASH_RETENTION_DAYS: '366' } as NodeJS.ProcessEnv)).toThrow(ConfigError);
  });
});
