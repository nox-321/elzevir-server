-- Identifiant Elzevir et modifications faites sur la liseuse (docs/SPEC-METADONNEES.md). Aucun fichier n'est touché ici.

-- Écrit dans le fichier (`urn:elzevir:<uuid>`) à sa prochaine réécriture, ou par « Marquer la bibliothèque ».
ALTER TABLE books ADD COLUMN uuid TEXT;
ALTER TABLE books ADD COLUMN uuid_in_file INTEGER NOT NULL DEFAULT 0;
-- Identifiant trouvé dans le fichier importé : indice d'un doublon, rien de plus. N'importe quel fichier peut en porter un.
ALTER TABLE books ADD COLUMN found_uuid TEXT;
UPDATE books SET uuid = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-'
  || substr('89AB', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)));
CREATE UNIQUE INDEX idx_books_uuid ON books(uuid);

-- Version que seul le marquage a remplacée depuis : la fiche n'a pas changé, une liseuse qui l'a reçue est à jour.
ALTER TABLE document_hashes ADD COLUMN only_marked_since INTEGER NOT NULL DEFAULT 0;

-- Remplacement d'un EPUB en cours, ou interrompu. Terminé au démarrage si le nouveau fichier est en place, oublié sinon.
CREATE TABLE epub_writes (
  book_id     INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  hash_md5    TEXT    NOT NULL,                   -- fichier à venir
  partial_md5 TEXT    NOT NULL,
  size        INTEGER NOT NULL,
  fields      TEXT                                -- fiche à venir, en JSON ; NULL : marquage, elle ne change pas
);

-- « Marquer la bibliothèque » : dernier lancement. Le reste à faire se lit dans `books.uuid_in_file`.
CREATE TABLE library_marking (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  state       TEXT    NOT NULL CHECK (state IN ('running', 'stopped', 'interrupted', 'space', 'error', 'done')),
  started_at  INTEGER NOT NULL,                   -- epoch en secondes
  finished_at INTEGER
);
CREATE TABLE marking_issues (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL CHECK (kind IN ('unmodifiable', 'failed')),
  reason  TEXT NOT NULL
);

-- Dernière valeur reçue de chaque liseuse pour chaque champ modifié sur elle. `pending` : à accepter ou à ignorer.
CREATE TABLE metadata_proposals (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,  -- une valeur nouvelle change d'identifiant : une page ouverte n'accepte que ce qu'elle montre
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  device_id   TEXT    NOT NULL,
  field       TEXT    NOT NULL CHECK (field IN ('title', 'authors', 'series', 'series_index', 'language', 'description')),
  value       TEXT    NOT NULL,                   -- JSON
  pending     INTEGER NOT NULL,
  received_at INTEGER NOT NULL,                   -- epoch en secondes
  UNIQUE (user_id, book_id, device_id, field)
);
CREATE INDEX idx_metadata_proposals_book ON metadata_proposals(book_id);

-- Valeurs ignorées : plus jamais proposées, d'où qu'elles viennent.
CREATE TABLE metadata_ignored (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  field   TEXT    NOT NULL,
  value   TEXT    NOT NULL,
  PRIMARY KEY (user_id, book_id, field, value)
) WITHOUT ROWID;

-- État du dernier envoi accepté, par fichier : la liseuse n'envoie que ce qui a changé.
CREATE TABLE metadata_states (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id   TEXT    NOT NULL,
  partial_md5 TEXT    NOT NULL,
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  state       TEXT    NOT NULL,
  PRIMARY KEY (user_id, device_id, partial_md5)
) WITHOUT ROWID;
CREATE INDEX idx_metadata_states_book ON metadata_states(book_id);

CREATE TRIGGER book_uuid AFTER INSERT ON books WHEN NEW.uuid IS NULL BEGIN
  UPDATE books SET uuid = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-'
    || substr('89AB', 1 + (random() & 3), 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))) WHERE id = NEW.id;
END;
