import type { Db } from '../db.js';
import { identifyDevice, pruneDevices, type DeviceIdentity, type DeviceInfo } from './devices.js';

/** Sauvegardes conservées par liseuse, puis par utilisateur. */
export const MAX_BACKUPS_PER_DEVICE = 10;
export const MAX_BACKUPS_PER_USER = 50;

/** Document envoyé par la liseuse ; `files` : nom du fichier de réglages → table de données. */
export interface BackupDocument extends Partial<DeviceIdentity> {
  format: 1;
  device: string;
  koreader_version: string;
  files: Record<string, unknown>;
}

interface BackupRow {
  id: number;
  /** Nom envoyé par la liseuse ; il l'identifie à défaut de `device_id`. */
  device: string;
  koreader_version: string;
  /** Epoch en secondes. */
  created_at: number;
  /** Taille du document en octets. */
  size: number;
}

export type BackupSummary = BackupRow & DeviceInfo;

/** Résumé montré sur le web : `files` ne donne que le nom des fichiers, jamais leur contenu. */
export type BackupOverview = BackupSummary & { files: string[] };

/**
 * Sauvegardes des réglages de KOReader. **Toutes** les méthodes exigent `userId` et filtrent dessus. L'ordre est celui
 * des identifiants, croissants : la date n'a qu'une résolution d'une seconde et dépend de l'horloge.
 */
export class BackupsRepo {
  constructor(private readonly db: Db) {}

  /** Enregistre une sauvegarde, au nom de la liseuse `identity` si elle s'est identifiée, et supprime les plus anciennes en trop, dans une seule transaction. */
  create(userId: number, document: BackupDocument, identity: DeviceIdentity | null, createdAt: number): number {
    const content = JSON.stringify(document);
    const run = this.db.transaction((): number => {
      const identifiedId = identity ? identifyDevice(this.db, userId, identity) : null;
      const id = Number(
        this.db
          .prepare(
            `INSERT INTO device_backups (user_id, device, koreader_version, content, size, created_at, identified_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(userId, document.device, document.koreader_version, content, Buffer.byteLength(content), createdAt, identifiedId)
          .lastInsertRowid,
      );
      const [sameDevice, value] =
        identifiedId === null ? ['identified_id IS NULL AND device = ?', document.device] : ['identified_id = ?', identifiedId];
      this.db
        .prepare(
          `DELETE FROM device_backups WHERE id IN (
             SELECT id FROM device_backups WHERE user_id = ? AND ${sameDevice} ORDER BY id DESC LIMIT -1 OFFSET ?)`,
        )
        .run(userId, value, MAX_BACKUPS_PER_DEVICE);
      this.db
        .prepare(
          `DELETE FROM device_backups WHERE id IN (
             SELECT id FROM device_backups WHERE user_id = ? ORDER BY id DESC LIMIT -1 OFFSET ?)`,
        )
        .run(userId, MAX_BACKUPS_PER_USER);
      pruneDevices(this.db, userId);
      return id;
    });
    return run.immediate();
  }

  /** La plus récente d'abord. */
  list(userId: number): BackupSummary[] {
    return this.db
      .prepare<[number], BackupSummary>(
        `SELECT b.id, b.device, d.device_id, d.name, d.model, b.koreader_version, b.created_at, b.size
           FROM device_backups b LEFT JOIN devices d ON d.id = b.identified_id
          WHERE b.user_id = ? ORDER BY b.id DESC`,
      )
      .all(userId);
  }

  /** Comme `list`, avec le nom des fichiers, extrait par SQLite : le contenu ne sort pas de la base. */
  listWithFiles(userId: number): BackupOverview[] {
    return this.db
      .prepare<[number], BackupSummary & { files: string }>(
        `SELECT b.id, b.device, d.device_id, d.name, d.model, b.koreader_version, b.created_at, b.size,
                (SELECT json_group_array(key) FROM json_each(b.content, '$.files')) AS files
           FROM device_backups b LEFT JOIN devices d ON d.id = b.identified_id
          WHERE b.user_id = ? ORDER BY b.id DESC`,
      )
      .all(userId)
      .map((row) => ({ ...row, files: JSON.parse(row.files) as string[] }));
  }

  /** Document complet, sous forme de texte JSON. */
  findContent(userId: number, id: number): string | undefined {
    return this.db
      .prepare<[number, number], { content: string }>('SELECT content FROM device_backups WHERE user_id = ? AND id = ?')
      .get(userId, id)?.content;
  }
}
