import type { Db } from '../db.js';

/** Identité d'une liseuse, telle qu'envoyée par le module. */
export interface DeviceIdentity {
  device_id: string;
  name: string;
  model: string;
}

/** Identité jointe aux données d'une liseuse ; tout est `null` pour une liseuse non identifiée (ancien module). */
export type DeviceInfo = DeviceIdentity | { [Field in keyof DeviceIdentity]: null };

/**
 * Identifiant interne de la liseuse, enregistrée ou mise à jour (nom, modèle). À son arrivée, elle reprend les données
 * sans identifiant qui portent le nom de son modèle, sauf si une autre liseuse de ce modèle est connue du compte : on ne
 * saurait pas à laquelle elles sont. À appeler dans une transaction.
 */
export function identifyDevice(db: Db, userId: number, { device_id, name: sent, model }: DeviceIdentity): number {
  const name = deviceName(db, userId, device_id, sent);
  const known = db
    .prepare<[number, string], { id: number }>('SELECT id FROM devices WHERE user_id = ? AND device_id = ?')
    .get(userId, device_id);
  if (known) {
    db.prepare('UPDATE devices SET name = ?, model = ? WHERE id = ?').run(name, model, known.id);
    return known.id;
  }
  const sameModel = db.prepare('SELECT 1 FROM devices WHERE user_id = ? AND model = ? LIMIT 1').get(userId, model);
  const id = Number(
    db.prepare('INSERT INTO devices (user_id, device_id, name, model) VALUES (?, ?, ?, ?)').run(userId, device_id, name, model)
      .lastInsertRowid,
  );
  if (!sameModel) {
    for (const table of ['device_backups', 'device_inventories']) {
      db.prepare(`UPDATE ${table} SET identified_id = ? WHERE user_id = ? AND device = ? AND identified_id IS NULL`).run(id, userId, model);
    }
  }
  return id;
}

/** Efface les liseuses dont il ne reste ni sauvegarde ni inventaire. */
export function pruneDevices(db: Db, userId: number): void {
  db.prepare(
    `DELETE FROM devices WHERE user_id = ?
        AND NOT EXISTS (SELECT 1 FROM device_backups b WHERE b.identified_id = devices.id)
        AND NOT EXISTS (SELECT 1 FROM device_inventories i WHERE i.identified_id = devices.id)`,
  ).run(userId);
}

/** Nom choisi sur le site pour cette liseuse, sinon celui qu'elle envoie. */
export function deviceName(db: Db, userId: number, deviceId: string, sent: string): string {
  const row = db.prepare<[number, string], { name: string }>('SELECT name FROM device_names WHERE user_id = ? AND device_id = lower(?)').get(userId, deviceId);
  return row?.name ?? sent;
}

/** Liseuses identifiées, vues du site. `deviceId` : leur identifiant, en minuscules. */
export class DevicesRepo {
  constructor(private readonly db: Db) {}

  /** Nom qui l'emporte désormais sur celui de la liseuse. `false` si le compte ne la connaît pas. */
  rename(userId: number, deviceId: string, name: string): boolean {
    const run = this.db.transaction((): boolean => {
      if (!this.isKnown(userId, deviceId)) return false;
      this.db.prepare('INSERT OR REPLACE INTO device_names (user_id, device_id, name) VALUES (?, ?, ?)').run(userId, deviceId, name);
      this.db.prepare('UPDATE devices SET name = ? WHERE user_id = ? AND lower(device_id) = ?').run(name, userId, deviceId);
      this.db.prepare('UPDATE device_tokens SET name = ? WHERE user_id = ? AND device_id = ?').run(name, userId, deviceId);
      return true;
    });
    return run.immediate();
  }

  /**
   * Révoque l'accès de la liseuse et retire ses envois en attente et son inventaire. Ses sauvegardes, les surlignages et le temps
   * de lecture qu'elle a envoyés restent. `false` si le compte ne la connaît pas.
   */
  forget(userId: number, deviceId: string): boolean {
    const run = this.db.transaction((): boolean => {
      if (!this.isKnown(userId, deviceId)) return false;
      // Une association confirmée que la liseuse n'est pas encore venue chercher lui rendrait son accès.
      for (const table of ['device_tokens', 'device_pairings']) {
        this.db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND device_id = ?`).run(userId, deviceId);
      }
      this.db
        .prepare('DELETE FROM device_inventories WHERE user_id = ? AND identified_id IN (SELECT id FROM devices WHERE user_id = ? AND lower(device_id) = ?)')
        .run(userId, userId, deviceId);
      pruneDevices(this.db, userId);
      if (!this.isKnown(userId, deviceId)) this.db.prepare('DELETE FROM device_names WHERE user_id = ? AND device_id = ?').run(userId, deviceId);
      return true;
    });
    return run.immediate();
  }

  private isKnown(userId: number, deviceId: string): boolean {
    const row = this.db
      .prepare<{ userId: number; deviceId: string }, { known: number }>(
        `SELECT EXISTS (SELECT 1 FROM devices WHERE user_id = @userId AND lower(device_id) = @deviceId)
             OR EXISTS (SELECT 1 FROM device_tokens WHERE user_id = @userId AND device_id = @deviceId) AS known`,
      )
      .get({ userId, deviceId });
    return row?.known === 1;
  }
}
