-- Surlignages faits ou corrigés dans le lecteur web, et ce qu'il en reste à faire sur les liseuses. Contrat : `docs/COMPANION.md`.

-- Envoyés par le module 1.7.0 ; NULL d'une version plus ancienne.
ALTER TABLE annotations ADD COLUMN pos0 TEXT;
ALTER TABLE annotations ADD COLUMN pos1 TEXT;
ALTER TABLE annotations ADD COLUMN color TEXT;
ALTER TABLE annotations ADD COLUMN drawer TEXT;

CREATE TABLE site_highlights (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,  -- jamais réattribué : les changements proposés en dépendent
  uuid       TEXT    NOT NULL UNIQUE,            -- identifiant donné aux liseuses
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  cfi        TEXT,                               -- NULL après une fusion avec un livre au texte différent
  pos0       TEXT,                               -- XPointers ; NULL si la conversion n'est pas certaine : jamais envoyé
  pos1       TEXT,
  section    INTEGER NOT NULL,                   -- fichier du fil de lecture, à partir de 1, et part de ce fichier : ordre dans le livre
  fraction   REAL    NOT NULL,
  text       TEXT    NOT NULL,
  note       TEXT,
  color      TEXT    NOT NULL,
  drawer     TEXT    NOT NULL,
  chapter    TEXT,
  created_at INTEGER NOT NULL,                   -- epoch en secondes
  revision   INTEGER NOT NULL DEFAULT 1,
  deleted_at INTEGER                             -- gardé tant qu'une liseuse l'a encore
);
CREATE INDEX idx_site_highlights_book ON site_highlights(book_id, user_id);
CREATE INDEX idx_site_highlights_user ON site_highlights(user_id);

-- Copie, sur une liseuse, d'un surlignage du site : elle ne se montre pas deux fois.
ALTER TABLE annotations ADD COLUMN site_id INTEGER REFERENCES site_highlights(id) ON DELETE SET NULL;
CREATE INDEX idx_annotations_site ON annotations(site_id) WHERE site_id IS NOT NULL;

-- Ce que l'on sait de cette copie. `linking` : la liseuse avait déjà ce passage ; `conflict` : elle l'a changé depuis. Ces deux
-- états attendent son prochain envoi. `removed`, `refused` : elle ne l'a pas, et ne le recevra plus.
CREATE TABLE site_highlight_copies (
  highlight_id INTEGER NOT NULL REFERENCES site_highlights(id) ON DELETE CASCADE,
  device_id    TEXT    NOT NULL,
  state        TEXT    NOT NULL CHECK (state IN ('added', 'linking', 'conflict', 'removed', 'refused')),
  note         TEXT,                             -- dernières valeurs connues sur la liseuse
  color        TEXT,
  PRIMARY KEY (highlight_id, device_id)
) WITHOUT ROWID;

-- Correction, sur le site, d'un surlignage fait sur une liseuse : elle s'applique à l'affichage jusqu'à ce que la liseuse l'ait faite.
CREATE TABLE annotation_edits (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  device_id  TEXT    NOT NULL,
  pos0       TEXT    NOT NULL,
  pos1       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL DEFAULT '',
  action     TEXT    NOT NULL CHECK (action IN ('update', 'delete')),
  was_note   TEXT,                               -- valeurs de la liseuse
  was_color  TEXT,
  note       TEXT,
  color      TEXT,
  revision   INTEGER NOT NULL DEFAULT 1,
  applied    INTEGER NOT NULL DEFAULT 0 CHECK (applied IN (0, 1)),
  UNIQUE (user_id, book_id, device_id, pos0, pos1, created_at)
);
CREATE INDEX idx_annotation_edits_book ON annotation_edits(book_id);

-- Changements proposés à une liseuse, et leurs valeurs d'alors : son compte rendu peut arriver après une autre correction.
CREATE TABLE highlight_offers (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id    TEXT    NOT NULL,
  change       TEXT    NOT NULL,
  highlight_id INTEGER REFERENCES site_highlights(id) ON DELETE CASCADE,
  edit_id      INTEGER REFERENCES annotation_edits(id) ON DELETE CASCADE,
  action       TEXT    NOT NULL CHECK (action IN ('add', 'update', 'delete')),
  was_note     TEXT,
  was_color    TEXT,
  note         TEXT,
  color        TEXT,
  PRIMARY KEY (user_id, device_id, change),
  CHECK ((highlight_id IS NULL) != (edit_id IS NULL))
) WITHOUT ROWID;
CREATE INDEX idx_highlight_offers_highlight ON highlight_offers(highlight_id);
CREATE INDEX idx_highlight_offers_edit ON highlight_offers(edit_id);

ALTER TABLE users ADD COLUMN highlights_to_device INTEGER NOT NULL DEFAULT 1 CHECK (highlights_to_device IN (0, 1));
