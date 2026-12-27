-- Polices destinées aux liseuses du compte. Le fichier est dans `DATA_DIR/fonts/<id>.<format>`.
CREATE TABLE fonts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,   -- jamais réattribué : il nomme le fichier
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,                    -- nom de fichier assaini, sans extension
  format     TEXT    NOT NULL CHECK (format IN ('ttf', 'otf')),
  family     TEXT    NOT NULL,
  style      TEXT    NOT NULL,
  size       INTEGER NOT NULL,
  sha256     TEXT    NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  UNIQUE (user_id, sha256)
);
