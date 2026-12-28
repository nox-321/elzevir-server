import type { Db } from '../db.js';
import { LIBRARY } from './library.js';

/** Tomes manquants d'une série. */
export interface SeriesGaps {
  /** Suites de numéros, bornes comprises : `[3, 3]`, `[5, 7]`. */
  missing: Array<[number, number]>;
  /** Tous ignorés : `missing` est vide. */
  ignored: boolean;
}

/** Numéros entiers absents de `start` au plus grand tome. Un tome 4.5 n'est pas le tome 4. */
export function findGaps(indexes: readonly number[], start = 1): Array<[number, number]> {
  const last = Math.floor(Math.max(0, ...indexes));
  const owned = [...new Set(indexes.filter((index) => Number.isInteger(index) && index >= start))].sort((a, b) => a - b);
  const gaps: Array<[number, number]> = [];
  let next = start;
  for (const index of [...owned, last + 1]) {
    if (index > next) gaps.push([next, index - 1]);
    next = Math.max(next, index + 1);
  }
  return gaps;
}

/** Tomes manquants des séries d'un compte. **Toutes** les méthodes exigent `userId`. */
export class SeriesGapsRepo {
  constructor(private readonly db: Db) {}

  /** Séries où il manque quelque chose, y compris ce que le compte a ignoré. */
  list(userId: number): Map<string, SeriesGaps> {
    const ignored = new Map(
      this.db
        .prepare<[number], { series: string; up_to: number }>('SELECT series, up_to FROM ignored_gaps WHERE user_id = ?')
        .all(userId)
        .map((row) => [row.series, row.up_to]),
    );
    const map = new Map<string, SeriesGaps>();
    for (const [series, indexes] of this.indexes(userId)) {
      if (findGaps(indexes).length === 0) continue;
      const missing = findGaps(indexes, (ignored.get(series) ?? 0) + 1);
      map.set(series, { missing, ignored: missing.length === 0 });
    }
    return map;
  }

  /** N'annonce plus les tomes qui manquent aujourd'hui, ou les annonce de nouveau. Un tome manquant plus loin le sera toujours. */
  setIgnored(userId: number, series: string, ignored: boolean): void {
    const run = this.db.transaction((): void => {
      if (!ignored) {
        this.db.prepare('DELETE FROM ignored_gaps WHERE user_id = ? AND series = ?').run(userId, series);
        return;
      }
      const last = Math.floor(Math.max(0, ...(this.indexes(userId).get(series) ?? [])));
      if (last > 0) this.db.prepare('INSERT OR REPLACE INTO ignored_gaps (user_id, series, up_to) VALUES (?, ?, ?)').run(userId, series, last);
    });
    run.immediate();
  }

  private indexes(userId: number): Map<string, number[]> {
    const map = new Map<string, number[]>();
    const rows = this.db
      .prepare<[number], { series: string; series_index: number }>(
        `SELECT DISTINCT series, series_index FROM ${LIBRARY}
          WHERE user_id = ? AND deleted_at IS NULL AND TRIM(series) != '' AND series_index IS NOT NULL`,
      )
      .all(userId);
    for (const { series, series_index: index } of rows) {
      const indexes = map.get(series);
      if (indexes) indexes.push(index);
      else map.set(series, [index]);
    }
    return map;
  }
}
