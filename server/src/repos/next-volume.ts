import type { Db } from '../db.js';
import { LIBRARY, ON_DEVICE, presentOn } from './library.js';
import { offeredTo, queueSend, type DeviceView } from './sends.js';

/**
 * Le livre vient de passer à « terminé » : marque à envoyer le tome suivant de sa série, si le compte l'a demandé. À appeler
 * dans la transaction qui change l'état, et seulement quand il change.
 *
 * - Une seule fois par livre terminé, même si rien n'a été marqué : décocher le tome suivant n'est donc jamais annulé.
 * - Le tome suivant est le plus petit numéro supérieur, sans sauter de tome entier : après 1, 1.5 ou 2, jamais 3.
 * - Plusieurs livres peuvent porter ce numéro (EPUB et CBZ) : rien si l'un d'eux est déjà marqué, commencé, terminé, archivé
 *   ou sur une liseuse ; sinon un seul est marqué, de préférence dans le format du livre terminé.
 * - `view` : liseuse reconnue sur laquelle le livre a été terminé. Le tome suivant est pour elle, et seuls comptent alors ce
 *   qu'elle attend et ce qu'elle a. `null` (site, liseuse non reconnue) : pour toutes.
 */
export function flagNextVolume(db: Db, userId: number, entryId: number, view: DeviceView = null): void {
  const { changes } = db
    .prepare(
      `UPDATE library_entries SET next_volume_done = 1
        WHERE id = ? AND user_id = ? AND next_volume_done = 0
          AND (SELECT auto_next_volume FROM users WHERE id = library_entries.user_id) = 1`,
    )
    .run(entryId, userId);
  if (changes === 0) return;
  const taken = view === null ? `(b.sync_enabled = 1 OR ${ON_DEVICE})` : `(${offeredTo(view, 'b.')} OR ${presentOn(String(view))})`;
  const volumes = db
    .prepare<{ userId: number; entryId: number }, { id: number; available: number }>(
      `WITH done AS MATERIALIZED (
         SELECT series, series_index, format FROM ${LIBRARY}
          WHERE id = @entryId AND user_id = @userId AND TRIM(series) != '' AND series_index IS NOT NULL),
       later AS MATERIALIZED (
         SELECT b.id, b.user_id, b.book_id, b.since_md5, b.series_index, b.status, b.sync_enabled, b.format = done.format AS same_format
           FROM ${LIBRARY} b JOIN done ON b.series = done.series
          WHERE b.user_id = @userId AND b.deleted_at IS NULL AND b.id != @entryId
            AND b.series_index > done.series_index AND b.series_index <= CAST(done.series_index AS INTEGER) + 1)
       SELECT b.id, b.status = 'to_read' AND NOT ${taken} AS available
         FROM later b
        WHERE b.series_index = (SELECT MIN(series_index) FROM later)
        ORDER BY b.same_format DESC, b.id`,
    )
    .all({ userId, entryId });
  const [next] = volumes;
  if (!next || volumes.some(({ available }) => available === 0)) return;
  queueSend(db, userId, next.id, view === null ? null : [view]);
}
