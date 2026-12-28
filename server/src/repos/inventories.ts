import type { Db } from '../db.js';
import { AnnotationsRepo, FINGERPRINTS } from './annotations.js';
import { identifyDevice, pruneDevices, type DeviceIdentity, type DeviceInfo } from './devices.js';
import { recognizedFiles } from './library.js';
import { listReturnable } from './removals.js';

/** Liseuses conservées par utilisateur. */
export const MAX_INVENTORIES_PER_USER = 20;

/** Dernier inventaire d'une liseuse, compté en fichiers. */
interface InventoryRow {
  id: number;
  /** Nom envoyé par la liseuse ; il l'identifie à défaut de `device_id`. */
  device: string;
  /** Epoch en secondes. */
  received_at: number;
  /** Fichiers rattachés à un livre visible du compte. */
  matched: number;
  unknown: number;
}

export type InventorySummary = InventoryRow & DeviceInfo;

/** Inventaire enregistré, avec les empreintes reçues que la liseuse peut proposer d'envoyer. */
export type ReceivedInventory = InventorySummary & {
  /** Non reconnues, hors livres supprimés par ce compte. */
  unknownBooks: string[];
  /** Livres supprimés que ce compte peut faire revenir. */
  removedBooks: string[];
  /** Empreinte → identifiant du livre de ce compte, celui de son adresse de téléchargement. Une empreinte commune à plusieurs livres n'y est pas. */
  bookIds: Record<string, number>;
};

/** Liseuse où un livre a été vu, à la date de son dernier inventaire. */
export type DeviceSighting = DeviceInfo & {
  device: string;
  /** Epoch en secondes. */
  seen_at: number;
};

/**
 * Livres présents sur les liseuses. **Toutes** les méthodes exigent `userId` et filtrent dessus. Seules les empreintes
 * sont gardées ; leur lien avec les livres visibles du compte est refait à chaque lecture. MD5 attendus en minuscules.
 */
export class InventoriesRepo {
  constructor(private readonly db: Db) {}

  /** Remplace l'inventaire de la liseuse `identity`, ou, si elle ne s'est pas identifiée, de celle nommée `device`. Au-delà de la limite, les liseuses vues il y a le plus longtemps sont oubliées. */
  replace(
    userId: number,
    device: string,
    identity: DeviceIdentity | null,
    partialHashes: Iterable<string>,
    receivedAt: number,
  ): ReceivedInventory {
    const run = this.db.transaction((): ReceivedInventory => {
      const identifiedId = identity ? identifyDevice(this.db, userId, identity) : null;
      const conflict = identifiedId === null ? '(user_id, device) WHERE identified_id IS NULL' : '(identified_id)';
      const row = this.db
        .prepare<[number, string, number, number | null], { id: number }>(
          `INSERT INTO device_inventories (user_id, device, received_at, identified_id) VALUES (?, ?, ?, ?)
           ON CONFLICT ${conflict} DO UPDATE SET device = excluded.device, received_at = excluded.received_at
           RETURNING id`,
        )
        .get(userId, device, receivedAt, identifiedId);
      if (!row) throw new Error('Inventaire introuvable après écriture.');
      const before = this.mergedCopies(userId, row.id);
      this.db.prepare('DELETE FROM device_inventory_books WHERE inventory_id = ?').run(row.id);
      const insert = this.db.prepare('INSERT OR IGNORE INTO device_inventory_books (inventory_id, partial_md5) VALUES (?, ?)');
      for (const hash of partialHashes) insert.run(row.id, hash);
      if (identity) {
        const annotations = new AnnotationsRepo(this.db);
        const deviceId = identity.device_id.toLowerCase();
        const after = this.mergedCopies(userId, row.id);
        const reduced = [...before].filter(([id, copies]) => [...copies].some((edition) => !after.get(id)?.has(edition))).map(([id]) => id);
        annotations.detach(userId, deviceId, reduced);
        annotations.detachMissing(userId, deviceId, row.id);
      }
      this.db
        .prepare(
          `DELETE FROM device_inventories WHERE id IN (
             SELECT id FROM device_inventories WHERE user_id = ? ORDER BY (id = ?) DESC, received_at DESC, id DESC LIMIT -1 OFFSET ?)`,
        )
        .run(userId, row.id, MAX_INVENTORIES_PER_USER);
      pruneDevices(this.db, userId);
      const summary = this.list(userId).find(({ id }) => id === row.id);
      if (!summary) throw new Error('Inventaire introuvable après écriture.');
      return {
        ...summary,
        unknownBooks: this.listUnknown(userId, row.id),
        removedBooks: listReturnable(this.db, userId, row.id),
        bookIds: this.identify(userId, row.id),
      };
    });
    return run.immediate();
  }

  /** Livres réunissant des doublons fusionnés : éditions dont cette liseuse a un fichier (`''` : celle du livre lui-même). */
  private mergedCopies(userId: number, inventoryId: number): Map<number, Set<string>> {
    const map = new Map<number, Set<string>>();
    if (!this.db.prepare('SELECT 1 FROM uploaded_files WHERE user_id = ? AND edition IS NOT NULL LIMIT 1').get(userId)) return map;
    const rows = this.db
      .prepare<{ userId: number; inventoryId: number }, { id: number; edition: string }>(
        `WITH fingerprints AS MATERIALIZED ${FINGERPRINTS}
         SELECT DISTINCT f.id, COALESCE(f.edition, '') AS edition
           FROM device_inventory_books i JOIN fingerprints f ON f.partial_md5 = i.partial_md5
          WHERE i.inventory_id = @inventoryId AND f.id IN (SELECT id FROM fingerprints WHERE edition IS NOT NULL)`,
      )
      .all({ userId, inventoryId });
    for (const { id, edition } of rows) map.set(id, (map.get(id) ?? new Set()).add(edition));
    return map;
  }

  private identify(userId: number, inventoryId: number): Record<string, number> {
    const rows = this.db
      .prepare<{ userId: number; inventoryId: number }, { partial_md5: string; id: number }>(
        `WITH recognized AS MATERIALIZED (
           SELECT partial_md5, MIN(id) AS id FROM (${recognizedFiles('b.user_id = @userId')})
            GROUP BY partial_md5 HAVING COUNT(DISTINCT id) = 1)
         SELECT i.partial_md5, r.id FROM device_inventory_books i JOIN recognized r ON r.partial_md5 = i.partial_md5
          WHERE i.inventory_id = @inventoryId
          ORDER BY i.partial_md5`,
      )
      .all({ userId, inventoryId });
    return Object.fromEntries(rows.map((row) => [row.partial_md5, row.id]));
  }

  private listUnknown(userId: number, inventoryId: number): string[] {
    return this.db
      .prepare<{ userId: number; inventoryId: number }, { partial_md5: string }>(
        `WITH excluded AS MATERIALIZED (
           SELECT partial_md5 FROM (${recognizedFiles('b.user_id = @userId')})
           UNION
           SELECT f.partial_md5 FROM removals r JOIN removed_files f ON f.removal_id = r.id WHERE r.user_id = @userId)
         SELECT i.partial_md5 FROM device_inventory_books i
          WHERE i.inventory_id = @inventoryId
            AND NOT EXISTS (SELECT 1 FROM excluded x WHERE x.partial_md5 = i.partial_md5)
          ORDER BY i.partial_md5`,
      )
      .all({ userId, inventoryId })
      .map((row) => row.partial_md5);
  }

  /** L'inventaire le plus récent d'abord. */
  list(userId: number): InventorySummary[] {
    return this.db
      .prepare<{ userId: number }, InventorySummary>(
        `WITH recognized AS MATERIALIZED (
           SELECT DISTINCT partial_md5 FROM (${recognizedFiles('b.user_id = @userId')}))
         SELECT d.id, d.device, k.device_id, k.name, k.model, d.received_at, COUNT(r.partial_md5) AS matched,
                COUNT(i.partial_md5) - COUNT(r.partial_md5) AS unknown
           FROM device_inventories d
           LEFT JOIN devices k ON k.id = d.identified_id
           LEFT JOIN device_inventory_books i ON i.inventory_id = d.id
           LEFT JOIN recognized r ON r.partial_md5 = i.partial_md5
          WHERE d.user_id = @userId
          GROUP BY d.id
          ORDER BY d.received_at DESC, d.id DESC`,
      )
      .all({ userId });
  }

  /**
   * Vrai dès qu'une liseuse s'est manifestée : associée par code, ou connue par ce qu'elle a envoyé ou téléchargé. Une
   * liseuse réglée avec le mot de passe reste inconnue jusque-là.
   */
  knowsDevice(userId: number): boolean {
    const row = this.db
      .prepare<{ userId: number }, { known: number }>(
        `SELECT EXISTS (SELECT 1 FROM device_tokens WHERE user_id = @userId)
             OR EXISTS (SELECT 1 FROM device_inventories WHERE user_id = @userId)
             OR EXISTS (SELECT 1 FROM device_backups WHERE user_id = @userId)
             OR EXISTS (SELECT 1 FROM kosync_progress WHERE user_id = @userId)
             OR EXISTS (SELECT 1 FROM library_entries WHERE user_id = @userId AND sent_at IS NOT NULL) AS known`,
      )
      .get({ userId });
    return row?.known === 1;
  }

  /** Liseuses où se trouve chaque livre, la plus récemment vue d'abord ; les livres absents de toutes n'y figurent pas. */
  mapByBookIds(userId: number, bookIds: number[]): Map<number, DeviceSighting[]> {
    const map = new Map<number, DeviceSighting[]>();
    if (bookIds.length === 0) return map;
    const rows = this.db
      .prepare<{ userId: number; books: string }, DeviceSighting & { book_id: number; id: number }>(
        `WITH recognized AS MATERIALIZED (
           SELECT DISTINCT id AS book_id, partial_md5
             FROM (${recognizedFiles('b.user_id = @userId AND b.id IN (SELECT value FROM json_each(@books))')}))
         SELECT DISTINCT r.book_id, d.id, d.device, k.device_id, k.name, k.model, d.received_at AS seen_at
           FROM recognized r JOIN device_inventories d ON d.user_id = @userId
           JOIN device_inventory_books i ON i.inventory_id = d.id AND i.partial_md5 = r.partial_md5
           LEFT JOIN devices k ON k.id = d.identified_id
          ORDER BY d.received_at DESC, d.id DESC`,
      )
      .all({ userId, books: JSON.stringify(bookIds) });
    for (const { book_id: bookId, id: _id, ...sighting } of rows) {
      map.set(bookId, [...(map.get(bookId) ?? []), sighting]);
    }
    return map;
  }

  /** Efface l'inventaire d'une liseuse, pas ses sauvegardes ; il réapparaît à son prochain envoi. `false` si elle n'est pas à ce compte. */
  forget(userId: number, id: number): boolean {
    const run = this.db.transaction((): boolean => {
      const { changes } = this.db.prepare('DELETE FROM device_inventories WHERE id = ? AND user_id = ?').run(id, userId);
      pruneDevices(this.db, userId);
      return changes > 0;
    });
    return run.immediate();
  }
}
