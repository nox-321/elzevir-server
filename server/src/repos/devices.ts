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
export function identifyDevice(db: Db, userId: number, { device_id, name, model }: DeviceIdentity): number {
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
