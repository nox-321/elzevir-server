import type { Db } from '../db.js';
import type { FontFormat, FontInfo } from '../fonts/sfnt.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';

const MEBIBYTE = 1024 * 1024;

export const FONT_LIMITS = { fileBytes: 10 * MEBIBYTE, fonts: 40, accountBytes: 100 * MEBIBYTE };

export interface FontRecord {
  id: number;
  name: string;
  format: FontFormat;
  family: string;
  style: string;
  size: number;
  sha256: string;
}

export type NewFont = FontInfo & Pick<FontRecord, 'name' | 'size' | 'sha256'>;

const COLUMNS = 'id, name, format, family, style, size, sha256';

/** Polices de chaque compte. Aucune méthode ne donne accès à celles d'un autre. */
export class FontsRepo {
  constructor(private readonly db: Db) {}

  list(userId: number): FontRecord[] {
    return this.db
      .prepare<[number], FontRecord>(`SELECT ${COLUMNS} FROM fonts WHERE user_id = ? ORDER BY family COLLATE NOCASE, style COLLATE NOCASE, id`)
      .all(userId);
  }

  find(userId: number, id: number): FontRecord | undefined {
    return this.db.prepare<[number, number], FontRecord>(`SELECT ${COLUMNS} FROM fonts WHERE id = ? AND user_id = ?`).get(id, userId);
  }

  /**
   * Ajoute une police, dans les limites du compte. `store` met son fichier en place ; s'il échoue, rien n'est ajouté.
   * Un fichier déjà présent est rendu tel quel, sans appeler `store`.
   */
  add(userId: number, font: NewFont, store: (font: FontRecord) => void): { font: FontRecord; created: boolean } {
    const run = this.db.transaction(() => {
      const existing = this.db
        .prepare<[number, string], FontRecord>(`SELECT ${COLUMNS} FROM fonts WHERE user_id = ? AND sha256 = ?`)
        .get(userId, font.sha256);
      if (existing) return { font: existing, created: false };
      const present = this.list(userId);
      if (present.length >= FONT_LIMITS.fonts) throw new HttpError(409, msg('fonts.tooMany', { max: FONT_LIMITS.fonts }));
      if (present.reduce((sum, { size }) => sum + size, font.size) > FONT_LIMITS.accountBytes) {
        throw new HttpError(409, msg('fonts.accountFull', { max: FONT_LIMITS.accountBytes / MEBIBYTE }));
      }
      const [created] = this.db
        .prepare<[number, string, string, string, string, number, string], FontRecord>(
          `INSERT INTO fonts (user_id, name, format, family, style, size, sha256) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${COLUMNS}`,
        )
        .all(userId, font.name, font.format, font.family, font.style, font.size, font.sha256);
      if (!created) throw new Error('Ajout de la police impossible.');
      store(created);
      return { font: created, created: true };
    });
    return run.immediate();
  }

  /** Police supprimée, dont le fichier reste à effacer ; `undefined` si le compte ne l'a pas. */
  delete(userId: number, id: number): FontRecord | undefined {
    const [deleted] = this.db.prepare<[number, number], FontRecord>(`DELETE FROM fonts WHERE id = ? AND user_id = ? RETURNING ${COLUMNS}`).all(id, userId);
    return deleted;
  }
}
