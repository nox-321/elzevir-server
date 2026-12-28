-- Second lot de la 1.6.0 (docs/SPEC-LOT-1.6.0.md) : doublons, tomes manquants, objectif, noms de liseuses, notes et avis.

-- Fusion de doublons : les fichiers du livre écarté sont rattachés au livre gardé, compte par compte. `edition` : identifiant
-- (`books.uuid`) du livre d'où ils viennent, qui survit à son effacement ; NULL : fichiers du livre lui-même. `same_text` : le
-- contenu est le même, une position de lecture vaut donc pour les deux.
ALTER TABLE uploaded_files ADD COLUMN edition TEXT;
ALTER TABLE uploaded_files ADD COLUMN same_text INTEGER NOT NULL DEFAULT 1 CHECK (same_text IN (0, 1));
-- Mémoire d'une suppression : le livre peut revenir, avec les fichiers de ses doublons.
ALTER TABLE removed_files ADD COLUMN edition TEXT;
ALTER TABLE removed_files ADD COLUMN same_text INTEGER NOT NULL DEFAULT 1 CHECK (same_text IN (0, 1));
CREATE INDEX idx_uploaded_edition ON uploaded_files(edition) WHERE edition IS NOT NULL;

-- Le livre écarté est revenu (corbeille, partage, ajout, mode de bibliothèque) : ses fichiers le désignent de nouveau, pour
-- chaque compte qui le voit. Dans la base, pour qu'aucune façon de le faire revenir ne l'oublie.
CREATE VIEW returned_files AS
SELECT f.user_id, f.hash_md5, b.id AS book_id
  FROM uploaded_files f JOIN books b ON b.uuid = f.edition CROSS JOIN library_mode m
 WHERE EXISTS (SELECT 1 FROM library_entries e
                WHERE e.book_id = b.id AND e.held_at IS NOT NULL AND e.deleted_at IS NULL
                  AND (e.user_id = f.user_id OR e.shared = 1 OR m.mode = 'shared'));
CREATE TRIGGER merged_book_added AFTER INSERT ON library_entries WHEN NEW.held_at IS NOT NULL AND NEW.deleted_at IS NULL BEGIN
  UPDATE uploaded_files SET book_id = NEW.book_id, edition = NULL, same_text = 1
   WHERE edition = (SELECT uuid FROM books WHERE id = NEW.book_id)
     AND EXISTS (SELECT 1 FROM returned_files r WHERE r.user_id = uploaded_files.user_id AND r.hash_md5 = uploaded_files.hash_md5);
END;
CREATE TRIGGER merged_book_shown AFTER UPDATE OF held_at, shared, deleted_at ON library_entries
WHEN NEW.held_at IS NOT NULL AND NEW.deleted_at IS NULL BEGIN
  UPDATE uploaded_files SET book_id = NEW.book_id, edition = NULL, same_text = 1
   WHERE edition = (SELECT uuid FROM books WHERE id = NEW.book_id)
     AND EXISTS (SELECT 1 FROM returned_files r WHERE r.user_id = uploaded_files.user_id AND r.hash_md5 = uploaded_files.hash_md5);
END;
CREATE TRIGGER merged_mode_changed AFTER UPDATE OF mode ON library_mode BEGIN
  UPDATE uploaded_files
     SET book_id = (SELECT id FROM books WHERE uuid = uploaded_files.edition), edition = NULL, same_text = 1
   WHERE edition IS NOT NULL
     AND EXISTS (SELECT 1 FROM returned_files r WHERE r.user_id = uploaded_files.user_id AND r.hash_md5 = uploaded_files.hash_md5);
END;
-- Le livre gardé est effacé alors que l'autre est encore à la corbeille : ce dernier reprend ses fichiers.
CREATE TRIGGER merged_book_erased BEFORE DELETE ON books BEGIN
  UPDATE uploaded_files
     SET book_id = (SELECT id FROM books WHERE uuid = uploaded_files.edition), edition = NULL, same_text = 1
   WHERE book_id = OLD.id AND edition IN (SELECT uuid FROM books WHERE id != OLD.id);
END;

-- « Pas des doublons », par compte et par paire de livres.
CREATE TABLE not_duplicates (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_a  INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  book_b  INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, book_a, book_b),
  CHECK (book_a < book_b)
) WITHOUT ROWID;
CREATE INDEX idx_not_duplicates_a ON not_duplicates(book_a);
CREATE INDEX idx_not_duplicates_b ON not_duplicates(book_b);

-- Tomes manquants que le compte ne veut plus voir : ceux d'avant `up_to`, le plus grand tome qu'il avait alors.
CREATE TABLE ignored_gaps (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  series  TEXT    NOT NULL,
  up_to   INTEGER NOT NULL,
  PRIMARY KEY (user_id, series)
) WITHOUT ROWID;

-- Objectif de lecture, en livres.
CREATE TABLE reading_goals (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year    INTEGER NOT NULL,
  books   INTEGER NOT NULL CHECK (books > 0),
  PRIMARY KEY (user_id, year)
) WITHOUT ROWID;

-- Noms choisis sur le site : ils l'emportent sur ceux que les liseuses envoient. `device_id` en minuscules.
CREATE TABLE device_names (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT    NOT NULL,
  name      TEXT    NOT NULL,
  PRIMARY KEY (user_id, device_id)
) WITHOUT ROWID;

-- Note et avis, privés. `…_at` : dernière modification, epoch en secondes, effacement compris ; NULL : jamais remplis.
-- `…_device` : liseuse d'où vient la valeur ; NULL : le site.
ALTER TABLE library_entries ADD COLUMN rating INTEGER CHECK (rating BETWEEN 1 AND 5);
ALTER TABLE library_entries ADD COLUMN rating_at INTEGER;
ALTER TABLE library_entries ADD COLUMN rating_device TEXT;
ALTER TABLE library_entries ADD COLUMN review TEXT;
ALTER TABLE library_entries ADD COLUMN review_at INTEGER;
ALTER TABLE library_entries ADD COLUMN review_device TEXT;
-- Dernières valeurs reçues de chaque liseuse, par fichier : seul un changement compte.
CREATE TABLE device_reviews (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id   TEXT    NOT NULL,                   -- vide : liseuse qui ne s'est pas identifiée
  partial_md5 TEXT    NOT NULL,
  rating      INTEGER,
  review      TEXT,
  PRIMARY KEY (user_id, device_id, partial_md5)
) WITHOUT ROWID;
