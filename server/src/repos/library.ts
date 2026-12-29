/** Plus ancien détenteur d'un livre, corbeille comprise : celui qui l'a « ajouté ». Paramètre : colonne ou `?` du livre. */
export const firstHolder = (column: 'id' | 'user_id', book: string): string =>
  `(SELECT o.${column} FROM library_entries o WHERE o.book_id = ${book} AND o.held_at IS NOT NULL ORDER BY o.held_at, o.id LIMIT 1)`;

/** `private` : chacun ses livres, partagés un par un. `shared` : une seule bibliothèque pour tous les comptes. */
export const LIBRARY_MODES = ['private', 'shared'] as const;
export type LibraryMode = (typeof LIBRARY_MODES)[number];

/**
 * Livres visibles par chaque compte : partie commune (`books`) et partie personnelle (`library_entries`) réunies.
 * **Unique point de visibilité et de droits** : toute lecture faite pour un compte passe par
 * `FROM ${LIBRARY} b WHERE b.user_id = ?`, qui ne contient que ce qu'il voit ou peut restaurer.
 *
 * Un compte « détient » un livre qu'il a ajouté (`held_at`). Mode séparé : il voit ce qu'il détient et ce qu'un autre
 * partage avec tous (`shared`) ou avec lui (`entry_shares`, dont `chosen_shares` est le nombre). Mode commun : il voit tout ce que quelqu'un détient. Le mode ne modifie aucune entrée : on peut en changer
 * sans rien perdre.
 *
 * - `deleted_at` est `NULL` tant que le livre est visible ; `trashed_at` dit s'il est dans la corbeille du compte. Un
 *   livre supprimé par son détenteur peut être les deux à la fois : un autre compte le partage.
 * - En mode commun, un livre est à la corbeille quand tous ses détenteurs l'y ont mis. Elle n'est montrée qu'à ceux qui
 *   peuvent supprimer : le plus ancien détenteur (« ajouté par ») et les administrateurs.
 * - `held` : détenu et hors corbeille. `shared_elsewhere` : visible aussi grâce à un autre compte.
 * - `id` est celui de l'entrée, le seul que l'on montre ; `book_id`, commun à tous les comptes, ne sort jamais du serveur.
 * - `updated_at` ne précède jamais l'ajout : il trahirait sinon un livre déjà présent chez un autre compte.
 */
export const LIBRARY = `(
  SELECT v.id, v.user_id, v.book_id, v.title, v.sort_title, v.authors_json, v.series, v.series_index, v.language, v.isbn,
         v.publisher, v.published_date, v.description, v.tags_json, v.file_path, v.file_hash_md5, v.file_size, v.cover_path, v.format, v.reading_direction,
         v.details_in_file,
         v.status, v.status_source, v.sync_enabled, v.open_since, v.sent_at, v.since_md5, v.added_at, v.updated_at,
         v.rating, v.shared, v.chosen_shares, v.held, v.shared_elsewhere, v.trashed_at,
         CASE WHEN v.held OR v.shared_elsewhere THEN NULL ELSE v.trashed_at END AS deleted_at,
         v.held OR (v.mode = 'shared' AND v.shared_elsewhere) AS can_edit,
         v.held AND v.mode = 'private' AS can_share,
         CASE v.mode WHEN 'private' THEN v.held ELSE v.in_charge AND (v.held OR v.shared_elsewhere) END AS can_delete
    FROM (
      SELECT e.id, e.user_id, e.book_id, b.title, b.sort_title, b.authors_json, b.series, b.series_index, b.language,
             b.isbn, b.publisher, b.published_date, b.description, b.tags_json, b.file_path, b.file_hash_md5, b.file_size, b.cover_path,
             b.format, b.reading_direction, b.details_in_file,
             e.status, e.status_source, e.sync_enabled, e.open_since, e.sent_at, e.since_md5, e.added_at, e.rating, e.shared, m.mode,
             (SELECT COUNT(*) FROM entry_shares s WHERE s.entry_id = e.id) AS chosen_shares,
             MAX(b.updated_at, e.updated_at) AS updated_at,
             e.held_at IS NOT NULL AND e.deleted_at IS NULL AS held,
             EXISTS (SELECT 1 FROM library_entries o
                      WHERE o.book_id = e.book_id AND o.user_id != e.user_id AND o.held_at IS NOT NULL
                        AND o.deleted_at IS NULL AND (m.mode = 'shared' OR o.shared = 1
                             OR EXISTS (SELECT 1 FROM entry_shares s WHERE s.entry_id = o.id AND s.user_id = e.user_id))) AS shared_elsewhere,
             IN_CHARGE AS in_charge,
             CASE WHEN m.mode = 'private' THEN e.deleted_at
                  WHEN IN_CHARGE
                  THEN (SELECT CASE WHEN COUNT(*) = COUNT(o.deleted_at) THEN MAX(o.deleted_at) END
                          FROM library_entries o WHERE o.book_id = e.book_id AND o.held_at IS NOT NULL)
              END AS trashed_at
        FROM library_entries e JOIN books b ON b.id = e.book_id JOIN users u ON u.id = e.user_id CROSS JOIN library_mode m
    ) v
   WHERE v.held OR v.shared_elsewhere OR v.trashed_at IS NOT NULL
)`.replaceAll(
  'IN_CHARGE',
  `(u.role = 'admin' OR e.id = ${firstHolder('id', 'e.book_id')})`,
);

/** Condition sur `library_entries`, pour un `UPDATE` : entrée d'un livre visible. Paramètres : l'entrée, puis le compte. */
export const VISIBLE_ENTRY = `id = (SELECT b.id FROM ${LIBRARY} b WHERE b.id = ? AND b.user_id = ? AND b.deleted_at IS NULL)`;

/** Date de `held_at` : la milliseconde départage deux ajouts rapprochés. */
export const NOW_MS = "strftime('%Y-%m-%d %H:%M:%f', 'now')";

/**
 * Condition sur `h` (`document_hashes`) et `b` (`LIBRARY`) : empreintes que le livre a eues depuis son arrivée chez ce
 * compte. Les précédentes révéleraient les corrections d'un autre. L'ordre des `rowid` est celui des insertions.
 */
export const KNOWN_HASH = `(b.since_md5 IS NULL
  OR h.rowid >= (SELECT s.rowid FROM document_hashes s WHERE s.hash_md5 = b.since_md5))`;

/**
 * Condition sur `h` et `b` : empreintes qui font reconnaître le livre sur une liseuse de ce compte. Celles de `KNOWN_HASH`,
 * et celles des fichiers qu'il a lui-même téléchargés : il les a eus, les reconnaître ne lui révèle rien.
 */
const RECOGNIZED_HASH = `(${KNOWN_HASH}
  OR EXISTS (SELECT 1 FROM received_files r WHERE r.user_id = b.user_id AND r.hash_md5 = h.hash_md5))`;

/**
 * Fichiers qui font reconnaître un livre visible sur une liseuse du compte : ses versions connues, et les fichiers que ce
 * compte a lui-même envoyés (`uploaded_files`). `condition` porte sur `b` (`LIBRARY`) et doit désigner le ou les comptes ;
 * elle figure deux fois dans la requête : paramètres nommés. `partial_md5` peut être `NULL`. `edition`, `same_text` : fichier
 * d'un doublon fusionné avec ce livre, voir `DuplicatesRepo`.
 */
export const recognizedFiles = (condition: string): string => `
  SELECT b.user_id, b.id, b.book_id, h.hash_md5, h.partial_md5, NULL AS edition, 1 AS same_text FROM ${LIBRARY} b JOIN document_hashes h ON h.book_id = b.book_id
   WHERE b.deleted_at IS NULL AND ${RECOGNIZED_HASH} AND ${condition}
  UNION
  SELECT b.user_id, b.id, b.book_id, f.hash_md5, f.partial_md5, f.edition, f.same_text FROM ${LIBRARY} b
    JOIN uploaded_files f ON f.book_id = b.book_id AND f.user_id = b.user_id
   WHERE b.deleted_at IS NULL AND ${condition}`;

/** Inventaire `d` de la liseuse associée par l'accès `token` : colonne ou nombre. */
const inventoryOf = (token: string): string =>
  `d.identified_id IN (SELECT k.id FROM devices k JOIN device_tokens a ON a.user_id = k.user_id AND a.device_id = lower(k.device_id) WHERE a.id = ${token})`;

function onDevice(inventory: string): string {
  const inInventory = (file: string): string => `EXISTS (
  SELECT 1 FROM device_inventories d JOIN device_inventory_books i ON i.inventory_id = d.id AND i.partial_md5 = ${file}.partial_md5
   WHERE d.user_id = b.user_id AND ${inventory})`;
  return `(EXISTS (
  SELECT 1 FROM document_hashes h WHERE h.book_id = b.book_id AND ${RECOGNIZED_HASH} AND ${inInventory('h')})
  OR EXISTS (
  SELECT 1 FROM uploaded_files f WHERE f.book_id = b.book_id AND f.user_id = b.user_id AND ${inInventory('f')}))`;
}

/** Condition sur `b` : livre présent dans le dernier inventaire d'au moins une liseuse de ce compte. */
export const ON_DEVICE = onDevice('1');

/** Reçu par une liseuse associée depuis son dernier inventaire. `where` porte sur `t` (`book_send_targets`). */
const receivedSince = (where: string): string => `EXISTS (
  SELECT 1 FROM book_send_targets t WHERE t.entry_id = b.id AND ${where}
     AND t.received_at > COALESCE((SELECT MAX(d.received_at) FROM device_inventories d WHERE ${inventoryOf('t.token_id')}), 0))`;

/** Condition sur `b` : comme `PRESENT`, pour la seule liseuse associée par cet accès (paramètre nommé ou nombre). */
export const presentOn = (token: string): string => `(${onDevice(inventoryOf(token))} OR ${receivedSince(`t.token_id = ${token}`)})`;

/**
 * Condition sur `b` : livre présent sur une liseuse, pour autant qu'on le sache. Il est dans un inventaire, ou il est parti
 * depuis le dernier (celui de cette liseuse, si elle est associée) : une liseuse sans le module Elzevir n'en envoie jamais,
 * seul l'envoi compte alors.
 */
export const PRESENT = `(${ON_DEVICE} OR ${receivedSince('1')} OR (b.sent_at IS NOT NULL
  AND unixepoch(b.sent_at) > COALESCE((SELECT MAX(d.received_at) FROM device_inventories d WHERE d.user_id = b.user_id), 0)))`;

/** Condition sur une table par compte : lignes touchées par une suppression de ce compte, toutes en mode commun. */
export const CONCERNED = "(user_id = ? OR (SELECT mode FROM library_mode) = 'shared')";
