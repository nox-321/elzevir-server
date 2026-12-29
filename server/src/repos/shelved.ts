import type { BookFormat } from '../formats.js';
import type { BookStatus } from './books.js';
import { LIBRARY } from './library.js';

/** Règle d'une étagère automatique : le livre répond à tous les critères donnés, avec l'une au moins des étiquettes voulues. */
export interface ShelfRule {
  tags?: string[] | undefined;
  author?: string | undefined;
  series?: string | undefined;
  language?: string | undefined;
  status?: BookStatus | undefined;
  format?: BookFormat | undefined;
  /** Note au moins égale. */
  rating?: number | undefined;
}

const criterion = (key: string, condition: string): string => `(s.rule ->> '$.${key}' IS NULL OR ${condition})`;

/** Du moins coûteux au plus coûteux. Étiquettes, auteur et série sont comparés sans tenir compte de la casse ni des accents. */
const MATCHES = [
  criterion('language', "b.language = s.rule ->> '$.language'"),
  criterion('status', "b.status = s.rule ->> '$.status'"),
  criterion('format', "b.format = s.rule ->> '$.format'"),
  criterion('rating', "b.rating >= s.rule ->> '$.rating'"),
  criterion(
    'tags',
    "EXISTS (SELECT 1 FROM json_each(b.tags_json) t WHERE fold(t.value) IN (SELECT fold(w.value) FROM json_each(s.rule, '$.tags') w))",
  ),
  criterion('author', "EXISTS (SELECT 1 FROM json_each(b.authors_json) a WHERE fold(a.value ->> '$.name') = fold(s.rule ->> '$.author'))"),
  criterion('series', "fold(b.series) = fold(s.rule ->> '$.series')"),
].join('\n     AND ');

/**
 * Contenu des étagères, rangées à la main ou par une règle : colonnes `shelf_id`, `book_id` et `position`. À joindre à `LIBRARY`
 * pour le compte de l'étagère : un livre qu'il ne voit plus y garde sa place. `condition` porte sur `b` (`LIBRARY`) et limite les
 * livres auxquels les règles sont appliquées.
 */
export const shelved = (condition: string): string => `(
  SELECT sb.shelf_id, sb.book_id, sb.position FROM shelf_books sb
  UNION ALL
  SELECT s.id, b.book_id, 0 FROM shelves s JOIN ${LIBRARY} b ON b.user_id = s.user_id AND b.deleted_at IS NULL
   WHERE s.rule IS NOT NULL
     AND ${condition}
     AND ${MATCHES}
)`;

export const SHELVED = shelved('1');

/** Ordre des livres d'une étagère : `sb` (`SHELVED`), puis `b` ; ceux d'une règle n'ont pas de place, ils suivent leur série. */
export const SHELF_ORDER = "sb.position, fold(COALESCE(b.series, b.sort_title)), b.series_index, fold(b.sort_title), b.id";
