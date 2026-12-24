-- Schéma complet de départ. Il réunit les migrations 001 à 014 d'avant la publication du dépôt : leurs quatorze noms sont
-- inscrits dans `schema_migrations` à la création d'une base (`INITIAL_MIGRATIONS`, dans `db.ts`).
--
-- LA PROCHAINE MIGRATION S'APPELLE `015_….sql` : jamais de numéro inférieur, déjà pris. Ne plus modifier ce fichier, qui
-- n'est pas rejoué sur les bases existantes : tout changement de schéma passe par une nouvelle migration.

CREATE TABLE users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,                    -- argon2id (web)
  sync_key_md5  TEXT NOT NULL,                    -- clé kosync (MD5 exigé par le protocole)
  role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  language      TEXT NOT NULL DEFAULT 'auto',     -- `auto` ou un code du registre des langues, validé par le serveur
  date_format   TEXT NOT NULL DEFAULT 'auto',     -- `auto` ou une valeur de `lib/date-formats.ts`, validé par le serveur
  time_format   TEXT NOT NULL DEFAULT 'auto',     -- idem
  must_change_password INTEGER NOT NULL DEFAULT 0 -- 1 tant que le mot de passe est celui, temporaire, donné par un administrateur
                CHECK (must_change_password IN (0, 1))
);

CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,                    -- 32 octets hex, cookie httpOnly
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

-- Un livre (fichier et fiche) est commun à tous les comptes ; `library_entries` porte ce qui est propre à chacun.
CREATE TABLE books (
  id             INTEGER PRIMARY KEY,
  title          TEXT NOT NULL,
  sort_title     TEXT NOT NULL,                   -- sans article initial, accents NFC
  authors_json   TEXT NOT NULL DEFAULT '[]',      -- [{name:"Prénom Nom", file_as:"Nom, Prénom"}]
  series         TEXT,
  series_index   REAL,
  language       TEXT,
  isbn           TEXT,
  publisher      TEXT,
  published_date TEXT,
  description    TEXT,
  file_path      TEXT NOT NULL,                   -- relatif à /data/books
  file_hash_md5  TEXT NOT NULL UNIQUE,            -- hash COURANT du fichier
  file_size      INTEGER NOT NULL,
  cover_path     TEXT,
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  original_md5   TEXT                             -- fichier reçu, avant réécriture ; NULL pour les imports les plus anciens
);
CREATE UNIQUE INDEX idx_books_original ON books(original_md5);

-- Alias de hash : permet de rattacher la progression envoyée avec un ancien hash
CREATE TABLE document_hashes (
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  hash_md5    TEXT NOT NULL UNIQUE,
  is_current  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  partial_md5 TEXT,                               -- empreinte KOReader ; NULL pour les hashs les plus anciens
  PRIMARY KEY (book_id, hash_md5)
);
CREATE INDEX idx_hashes_partial ON document_hashes(partial_md5);

-- Le compte qui a ajouté un livre le détient (`held_at`) ; celui qui le voit seulement (partage, bibliothèque commune) a
-- aussi une entrée, conservée quand le livre lui devient invisible : son état, ses étagères et sa progression l'attendent.
CREATE TABLE library_entries (
  id            INTEGER PRIMARY KEY AUTOINCREMENT, -- identifiant public du livre (API, OPDS) : propre au compte, jamais réattribué
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id       INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'to_read'
                CHECK (status IN ('to_read','reading','read','archived')),
  status_source TEXT NOT NULL DEFAULT 'kosync'     -- 'kosync' : automatique
                CHECK (status_source IN ('manual','kosync')),
  sync_enabled  INTEGER NOT NULL DEFAULT 0 CHECK (sync_enabled IN (0, 1)),
  sent_at       TEXT,                              -- dernier envoi complet à la liseuse
  held_at       TEXT,                              -- ajout du livre par ce compte, à la milliseconde ; NULL s'il ne le détient pas
  shared        INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)), -- partagé par ce détenteur avec tous les comptes
  since_md5     TEXT,                              -- empreinte courante à l'arrivée d'un livre déjà connu du serveur ; NULL sinon
  deleted_at    TEXT,                              -- corbeille du détenteur
  added_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, book_id),
  CHECK (held_at IS NOT NULL OR (shared = 0 AND deleted_at IS NULL))
);
CREATE INDEX idx_entries_book  ON library_entries(book_id);
CREATE INDEX idx_entries_trash ON library_entries(deleted_at);

CREATE TABLE progress (                           -- inutilisée : voir `kosync_progress` et `web_progress`
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id        INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  percentage     REAL NOT NULL DEFAULT 0,
  position_xpath TEXT,
  device         TEXT,
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, book_id)
);

CREATE TABLE kosync_progress (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document   TEXT    NOT NULL,          -- hash envoyé par la liseuse
  progress   TEXT    NOT NULL,          -- XPointer ou numéro de page, opaque
  percentage REAL    NOT NULL CHECK (percentage BETWEEN 0 AND 1),
  device     TEXT    NOT NULL,
  device_id  TEXT    NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,          -- epoch en secondes
  PRIMARY KEY (user_id, document)
);

-- Position du lecteur web, à part de kosync_progress : KOReader ne sait pas lire un CFI.
CREATE TABLE web_progress (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  percentage REAL    NOT NULL CHECK (percentage BETWEEN 0 AND 1),
  locator    TEXT    NOT NULL,          -- JSON : {href, progression, cfi}
  updated_at INTEGER NOT NULL,          -- epoch en secondes
  PRIMARY KEY (user_id, book_id)
);

CREATE TABLE shelves (
  id       INTEGER PRIMARY KEY,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE shelf_books (
  shelf_id INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
  book_id  INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (shelf_id, book_id)
);

CREATE TABLE metadata_sources (                   -- cache + traçabilité de l'enrichissement
  book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  source     TEXT NOT NULL,                       -- 'openlibrary' | 'googlebooks' | 'manual'
  payload    TEXT NOT NULL,
  confidence INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (book_id, source)
);

-- Liseuses identifiées par le module. `device_id` n'a de sens que dans un compte. Le nom et le modèle ne sont écrits
-- qu'ici : renommer une liseuse renomme toutes ses données. Une ligne disparaît avec sa dernière donnée.
CREATE TABLE devices (
  id        INTEGER PRIMARY KEY,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT    NOT NULL,                    -- 32 chiffres hexadécimaux, tirés par la liseuse
  name      TEXT    NOT NULL,
  model     TEXT    NOT NULL,
  UNIQUE (user_id, device_id)
);

-- Sauvegardes des réglages de KOReader : document JSON opaque, jamais du code.
CREATE TABLE device_backups (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device           TEXT    NOT NULL,
  koreader_version TEXT    NOT NULL,
  content          TEXT    NOT NULL,    -- document complet, en JSON
  size             INTEGER NOT NULL,    -- taille de `content` en octets
  created_at       INTEGER NOT NULL,    -- epoch en secondes
  identified_id    INTEGER REFERENCES devices(id) -- NULL pour ce qu'envoie un ancien module, connu par le seul nom `device`
);
CREATE INDEX idx_device_backups_user ON device_backups(user_id, device);
CREATE INDEX idx_device_backups_identified ON device_backups(identified_id);

-- Inventaire de chaque liseuse : empreintes partielles (KOReader) des livres présents, telles que reçues. Le lien avec un
-- livre se fait à la lecture : un livre ajouté après l'envoi est reconnu, et rien d'autre ne dit au compte qu'il existe.
CREATE TABLE device_inventories (
  id            INTEGER PRIMARY KEY AUTOINCREMENT, -- jamais réattribué : « Oublier » ne peut pas viser une autre liseuse
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device        TEXT    NOT NULL,
  received_at   INTEGER NOT NULL,                  -- epoch en secondes
  identified_id INTEGER REFERENCES devices(id)     -- NULL : comme pour `device_backups`
);
-- Deux liseuses du même modèle envoient le même `device` : il n'est unique que sans identifiant.
CREATE INDEX idx_device_inventories_user ON device_inventories(user_id);
CREATE UNIQUE INDEX idx_device_inventories_name ON device_inventories(user_id, device) WHERE identified_id IS NULL;
CREATE UNIQUE INDEX idx_device_inventories_identified ON device_inventories(identified_id);
CREATE TABLE device_inventory_books (
  inventory_id INTEGER NOT NULL REFERENCES device_inventories(id) ON DELETE CASCADE,
  partial_md5  TEXT    NOT NULL,
  PRIMARY KEY (inventory_id, partial_md5)
) WITHOUT ROWID;

-- Versions d'un livre qu'un compte a téléchargées. `since_md5` avance quand un livre disparaît puis revient chez lui, et
-- masque alors des versions qu'il a pourtant eues : elles restent reconnues sur sa liseuse.
CREATE TABLE received_files (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash_md5 TEXT    NOT NULL,
  book_id  INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, hash_md5)
) WITHOUT ROWID;
CREATE INDEX idx_received_book ON received_files(book_id);

-- Fichiers envoyés par chaque compte (web ou liseuse), tels que reçus, avant réécriture, et versions qu'il avait d'un livre
-- supprimé puis ajouté de nouveau. Une copie restée sur la liseuse est reconnue, et sa progression rattachée au livre, pour
-- ce seul compte : les autres n'apprennent rien de ce qu'il a envoyé.
CREATE TABLE uploaded_files (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash_md5    TEXT    NOT NULL,
  partial_md5 TEXT    NOT NULL,                  -- empreinte KOReader
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, hash_md5)
) WITHOUT ROWID;
CREATE INDEX idx_uploaded_book    ON uploaded_files(book_id);
CREATE INDEX idx_uploaded_partial ON uploaded_files(user_id, partial_md5);

-- Livres supprimés par un compte, et leurs empreintes : la liseuse ne les renvoie pas. La mémoire survit à la purge
-- (`book_id` devient NULL quand le livre est effacé) ; une restauration ou un nouvel ajout la lève.
CREATE TABLE removals (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
  -- 1 : ce compte pouvait supprimer le livre sans être administrateur (son détenteur, « ajouté par » en mode commun). Écrit
  -- à la purge, qui efface de quoi le retrouver ; tant que le livre existe, `LIBRARY` fait foi.
  could_delete INTEGER NOT NULL DEFAULT 0 CHECK (could_delete IN (0, 1)),
  UNIQUE (user_id, book_id)
);
CREATE INDEX idx_removals_book ON removals(book_id);
CREATE TABLE removed_files (
  removal_id  INTEGER NOT NULL REFERENCES removals(id) ON DELETE CASCADE,
  hash_md5    TEXT    NOT NULL,
  partial_md5 TEXT,
  PRIMARY KEY (removal_id, hash_md5)
) WITHOUT ROWID;

-- `LIBRARY_MODE`, recopié du .env à chaque démarrage : toutes les requêtes, celles des déclencheurs comprises, le lisent ici.
CREATE TABLE library_mode (
  id   INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL CHECK (mode IN ('private', 'shared'))
);
INSERT INTO library_mode (id, mode) VALUES (1, 'private');

-- Livres montrés à tous les comptes. Dans la bibliothèque commune, corbeille comprise (les administrateurs peuvent y
-- restaurer), et chacun les date du premier ajout.
CREATE VIEW public_books AS
SELECT e.book_id, CASE m.mode WHEN 'shared' THEN MIN(e.added_at) ELSE datetime('now') END AS added_at
  FROM library_mode m JOIN library_entries e
 WHERE e.held_at IS NOT NULL AND (m.mode = 'shared' OR (e.shared = 1 AND e.deleted_at IS NULL))
 GROUP BY e.book_id;

CREATE VIEW missing_entries AS
SELECT u.id AS user_id, p.book_id, b.file_hash_md5 AS since_md5, p.added_at
  FROM public_books p JOIN books b ON b.id = p.book_id CROSS JOIN users u
 WHERE NOT EXISTS (SELECT 1 FROM library_entries e WHERE e.user_id = u.id AND e.book_id = p.book_id);

-- Un compte a toujours une entrée pour chaque livre qu'on lui montre, y compris un compte créé hors du serveur (create-user).
CREATE TRIGGER entries_new_user AFTER INSERT ON users BEGIN
  INSERT INTO library_entries (user_id, book_id, since_md5, added_at)
  SELECT user_id, book_id, since_md5, added_at FROM missing_entries WHERE user_id = NEW.id ORDER BY added_at, book_id;
END;
CREATE TRIGGER entries_new_holder AFTER INSERT ON library_entries
WHEN NEW.held_at IS NOT NULL AND NEW.deleted_at IS NULL BEGIN
  INSERT INTO library_entries (user_id, book_id, since_md5, added_at)
  SELECT user_id, book_id, since_md5, added_at FROM missing_entries WHERE book_id = NEW.book_id;
END;
CREATE TRIGGER entries_book_shown AFTER UPDATE OF held_at, shared, deleted_at ON library_entries
WHEN NEW.held_at IS NOT NULL AND NEW.deleted_at IS NULL BEGIN
  INSERT INTO library_entries (user_id, book_id, since_md5, added_at)
  SELECT user_id, book_id, since_md5, added_at FROM missing_entries WHERE book_id = NEW.book_id;
END;
CREATE TRIGGER entries_mode_changed AFTER UPDATE OF mode ON library_mode BEGIN
  INSERT INTO library_entries (user_id, book_id, since_md5, added_at)
  SELECT user_id, book_id, since_md5, added_at FROM missing_entries ORDER BY added_at, book_id;
END;
