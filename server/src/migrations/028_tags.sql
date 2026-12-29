-- Genres et étiquettes, communs comme le reste de la fiche. NULL : pas encore lus dans le fichier, le serveur s'en charge au démarrage.
ALTER TABLE books ADD COLUMN tags_json TEXT;

-- Étagère automatique : règle en JSON (`ShelfRule`), ses livres ne sont pas dans `shelf_books`. NULL : rangée à la main.
ALTER TABLE shelves ADD COLUMN rule TEXT;

-- Correction de plusieurs livres : la dernière de chaque compte, avec ce qu'il en reste à faire.
CREATE TABLE bulk_edits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  state       TEXT    NOT NULL CHECK (state IN ('running', 'stopped', 'interrupted', 'space', 'error', 'done')),
  changes     TEXT    NOT NULL,                   -- JSON
  started_at  INTEGER NOT NULL,                   -- epoch en secondes
  finished_at INTEGER
);
CREATE TABLE bulk_edit_books (
  edit_id  INTEGER NOT NULL REFERENCES bulk_edits(id) ON DELETE CASCADE,
  entry_id INTEGER NOT NULL REFERENCES library_entries(id) ON DELETE CASCADE,
  rank     INTEGER NOT NULL,
  outcome  TEXT,                                  -- NULL : à faire ; `done`, ou raison de laisser le livre intact
  PRIMARY KEY (edit_id, entry_id)
) WITHOUT ROWID;
CREATE INDEX idx_bulk_edit_books_entry ON bulk_edit_books(entry_id);
