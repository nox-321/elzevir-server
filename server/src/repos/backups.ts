import type { Db } from '../db.js';
import { identifyDevice, pruneDevices, type DeviceIdentity, type DeviceInfo } from './devices.js';

/** Sauvegardes conservées par liseuse, puis par utilisateur, sans compter celles qui sont épinglées. */
export const MAX_BACKUPS_PER_DEVICE = 10;
export const MAX_BACKUPS_PER_USER = 50;
/** Sauvegardes épinglées par utilisateur. */
export const MAX_PINNED_BACKUPS = 10;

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
  /** Nom donné sur le site. */
  label: string | null;
  /** Épinglée : jamais effacée par la rotation. */
  pinned: boolean;
}

type StoredBackup<Backup> = Backup extends unknown ? Omit<Backup, 'pinned'> & { pinned: 0 | 1 } : never;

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
             SELECT id FROM device_backups WHERE user_id = ? AND pinned = 0 AND ${sameDevice} ORDER BY id DESC LIMIT -1 OFFSET ?)`,
        )
        .run(userId, value, MAX_BACKUPS_PER_DEVICE);
      this.db
        .prepare(
          `DELETE FROM device_backups WHERE id IN (
             SELECT id FROM device_backups WHERE user_id = ? AND pinned = 0 ORDER BY id DESC LIMIT -1 OFFSET ?)`,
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
      .prepare<[number], StoredBackup<BackupSummary>>(
        `SELECT b.id, b.device, d.device_id, d.name, d.model, b.koreader_version, b.created_at, b.size, b.label, b.pinned
           FROM device_backups b LEFT JOIN devices d ON d.id = b.identified_id
          WHERE b.user_id = ? ORDER BY b.id DESC`,
      )
      .all(userId)
      .map((row) => ({ ...row, pinned: row.pinned === 1 }));
  }

  /** Comme `list`, avec le nom des fichiers, extrait par SQLite : le contenu ne sort pas de la base. */
  listWithFiles(userId: number): BackupOverview[] {
    return this.db
      .prepare<[number], StoredBackup<BackupSummary> & { files: string }>(
        `SELECT b.id, b.device, d.device_id, d.name, d.model, b.koreader_version, b.created_at, b.size, b.label, b.pinned,
                (SELECT json_group_array(key) FROM json_each(b.content, '$.files')) AS files
           FROM device_backups b LEFT JOIN devices d ON d.id = b.identified_id
          WHERE b.user_id = ? ORDER BY b.id DESC`,
      )
      .all(userId)
      .map((row) => ({ ...row, pinned: row.pinned === 1, files: JSON.parse(row.files) as string[] }));
  }

  find(userId: number, id: number): BackupSummary | undefined {
    return this.list(userId).find((backup) => backup.id === id);
  }

  /** Change le nom ou l'épingle ; ce qui manque ne change pas. `full` : trop de sauvegardes sont déjà épinglées. */
  update(userId: number, id: number, change: { label?: string | null | undefined; pinned?: boolean | undefined }): BackupSummary | 'full' | undefined {
    const run = this.db.transaction((): BackupSummary | 'full' | undefined => {
      const backup = this.find(userId, id);
      if (!backup) return undefined;
      const { label = backup.label, pinned = backup.pinned } = change;
      if (pinned && !backup.pinned && this.list(userId).filter((other) => other.pinned).length >= MAX_PINNED_BACKUPS) return 'full';
      this.db.prepare('UPDATE device_backups SET label = ?, pinned = ? WHERE user_id = ? AND id = ?').run(label, pinned ? 1 : 0, userId, id);
      return { ...backup, label, pinned };
    });
    return run.immediate();
  }

  /** Une sauvegarde épinglée n'est supprimée qu'avec `evenPinned`. */
  remove(userId: number, id: number, evenPinned: boolean): 'removed' | 'pinned' | undefined {
    const run = this.db.transaction((): 'removed' | 'pinned' | undefined => {
      const backup = this.find(userId, id);
      if (!backup) return undefined;
      if (backup.pinned && !evenPinned) return 'pinned';
      this.db.prepare('DELETE FROM device_backups WHERE user_id = ? AND id = ?').run(userId, id);
      pruneDevices(this.db, userId);
      return 'removed';
    });
    return run.immediate();
  }

  /** Document complet, sous forme de texte JSON. */
  findContent(userId: number, id: number): string | undefined {
    return this.db
      .prepare<[number, number], { content: string }>('SELECT content FROM device_backups WHERE user_id = ? AND id = ?')
      .get(userId, id)?.content;
  }
}
