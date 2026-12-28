import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../config.js';

export const DATABASE_NAME = 'elzevir.db';
export const SECRET_NAME = 'session.secret';
/** Dossiers de `DATA_DIR` sauvegardés. Tout le reste (`tmp`, copies d'avant migration, sauvegardes) est laissé de côté. */
export const FOLDERS = ['books', 'covers', 'fonts', 'modules'] as const;

/** Dernière entrée de l'archive : une archive tronquée ne l'a pas. */
export const SUMMARY_NAME = 'elzevir-backup.json';

export type BackupConfig = Pick<Config, 'dataDir' | 'tmpDir' | 'backupDir' | 'databasePath' | 'booksDir' | 'coversDir' | 'fontsDir' | 'modulesDir'>;

/** Chemin que la restauration accepte d'écrire : relatif, sans `..`, et dans ce que le serveur sauvegarde. */
export function isBackupPath(name: string): boolean {
  if (name === DATABASE_NAME || name === SECRET_NAME) return true;
  const segments = name.split('/');
  return (
    segments.length >= 2 &&
    (FOLDERS as readonly string[]).includes(segments[0] ?? '') &&
    !/[\0-\x1f\x7f\\]/.test(name) &&
    segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  );
}

export const summarySchema = z.object({
  format: z.literal(1),
  /** Version du serveur qui a fait la sauvegarde. */
  elzevir: z.string().max(40),
  created_at: z.number().int(),
  /** `false` : sans les fichiers des livres. */
  books: z.boolean(),
  /** `entry` : nom dans l'archive. Il diffère de `path` pour un livre modifié pendant la sauvegarde, copié de nouveau. */
  files: z.array(z.object({ path: z.string(), entry: z.string(), size: z.number().int().min(0), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
});

export type BackupSummaryFile = z.infer<typeof summarySchema>;

/** Le dossier des sauvegardes ne doit pas se sauvegarder lui-même. */
export function isInsideBackup(dataDir: string, backupDir: string): boolean {
  return [...FOLDERS, 'tmp'].some((folder) => {
    const relative = path.relative(path.join(dataDir, folder), backupDir);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  });
}
