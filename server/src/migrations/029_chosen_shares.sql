-- Partage avec des comptes choisis. `library_entries.shared` = 1 : avec tous ; sinon, avec ceux que désigne cette table.
CREATE TABLE entry_shares (
  entry_id INTEGER NOT NULL REFERENCES library_entries(id) ON DELETE CASCADE, -- entrée du détenteur
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,           -- compte qui voit le livre
  PRIMARY KEY (entry_id, user_id)
) WITHOUT ROWID;
CREATE INDEX idx_entry_shares_user ON entry_shares(user_id);

-- Partager avec tous ou avec personne, ou ne plus détenir le livre, oublie les comptes choisis. La corbeille, elle, les garde.
CREATE TRIGGER entry_shares_reset BEFORE UPDATE OF held_at, shared ON library_entries
WHEN NEW.shared != OLD.shared OR NEW.held_at IS NULL BEGIN
  DELETE FROM entry_shares WHERE entry_id = NEW.id;
END;

-- Mêmes colonnes et même sens qu'en 001, un compte à la fois.
DROP VIEW missing_entries;
DROP VIEW public_books;
CREATE VIEW missing_entries AS
SELECT u.id AS user_id, b.id AS book_id, b.file_hash_md5 AS since_md5,
       CASE m.mode WHEN 'shared' THEN (SELECT MIN(h.added_at) FROM library_entries h WHERE h.book_id = b.id AND h.held_at IS NOT NULL)
                   ELSE datetime('now') END AS added_at
  FROM books b CROSS JOIN users u CROSS JOIN library_mode m
 WHERE NOT EXISTS (SELECT 1 FROM library_entries e WHERE e.user_id = u.id AND e.book_id = b.id)
   AND EXISTS (SELECT 1 FROM library_entries e
                WHERE e.book_id = b.id AND e.held_at IS NOT NULL
                  AND (m.mode = 'shared' OR (e.deleted_at IS NULL
                       AND (e.shared = 1 OR EXISTS (SELECT 1 FROM entry_shares s WHERE s.entry_id = e.id AND s.user_id = u.id)))));

DROP VIEW returned_files;
CREATE VIEW returned_files AS
SELECT f.user_id, f.hash_md5, b.id AS book_id
  FROM uploaded_files f JOIN books b ON b.uuid = f.edition CROSS JOIN library_mode m
 WHERE EXISTS (SELECT 1 FROM library_entries e
                WHERE e.book_id = b.id AND e.held_at IS NOT NULL AND e.deleted_at IS NULL
                  AND (e.user_id = f.user_id OR e.shared = 1 OR m.mode = 'shared'
                       OR EXISTS (SELECT 1 FROM entry_shares s WHERE s.entry_id = e.id AND s.user_id = f.user_id)));

-- Le livre apparaît chez un compte choisi, comme `entries_book_shown` et `merged_book_shown` pour tous.
CREATE TRIGGER entry_share_added AFTER INSERT ON entry_shares BEGIN
  INSERT INTO library_entries (user_id, book_id, since_md5, added_at)
  SELECT user_id, book_id, since_md5, added_at FROM missing_entries
   WHERE user_id = NEW.user_id AND book_id = (SELECT book_id FROM library_entries WHERE id = NEW.entry_id);
  UPDATE uploaded_files SET book_id = (SELECT id FROM books WHERE uuid = uploaded_files.edition), edition = NULL, same_text = 1
   WHERE user_id = NEW.user_id
     AND edition = (SELECT b.uuid FROM library_entries e JOIN books b ON b.id = e.book_id WHERE e.id = NEW.entry_id)
     AND EXISTS (SELECT 1 FROM returned_files r WHERE r.user_id = uploaded_files.user_id AND r.hash_md5 = uploaded_files.hash_md5);
END;
