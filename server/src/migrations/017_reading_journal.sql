-- Surlignages, notes et statistiques de lecture envoyés par les liseuses. Comme pour l'inventaire, seules les empreintes sont
-- gardées et le lien avec un livre se fait à la lecture : un livre supprimé puis ajouté de nouveau retrouve les siens.
-- `device_id` est celui de la liseuse, sans lien avec `devices` : oublier une liseuse n'efface rien ici.

CREATE TABLE annotation_sources (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id   TEXT    NOT NULL,
  partial_md5 TEXT    NOT NULL,
  state       TEXT,                              -- empreinte du contenu, calculée par la liseuse ; NULL : le livre a quitté la liseuse
  received_at INTEGER NOT NULL                   -- epoch en secondes
);
CREATE UNIQUE INDEX idx_annotation_sources_live ON annotation_sources(user_id, device_id, partial_md5) WHERE state IS NOT NULL;
CREATE INDEX idx_annotation_sources_user ON annotation_sources(user_id, partial_md5);
CREATE TABLE annotations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id  INTEGER NOT NULL REFERENCES annotation_sources(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,                   -- ordre dans le livre
  text       TEXT,                               -- passage surligné ; NULL pour une note posée sur une page
  note       TEXT,
  chapter    TEXT,
  page       TEXT,
  created_at TEXT,                               -- AAAA-MM-JJ HH:MM:SS, à l'heure de la liseuse
  CHECK (text IS NOT NULL OR note IS NOT NULL)
);
CREATE INDEX idx_annotations_source ON annotations(source_id, position);

CREATE TABLE reading_sources (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id   TEXT    NOT NULL,
  partial_md5 TEXT    NOT NULL,
  state       TEXT    NOT NULL,                  -- comme pour `annotation_sources`
  UNIQUE (user_id, device_id, partial_md5)
);
CREATE TABLE reading_days (
  source_id INTEGER NOT NULL REFERENCES reading_sources(id) ON DELETE CASCADE,
  day       TEXT    NOT NULL,                    -- AAAA-MM-JJ, à l'heure de la liseuse
  seconds   INTEGER NOT NULL,
  pages     INTEGER NOT NULL,
  PRIMARY KEY (source_id, day)
) WITHOUT ROWID;

-- Fin de lecture (epoch en secondes) ; NULL si le livre n'est pas terminé, ou l'était déjà avant cette migration.
ALTER TABLE library_entries ADD COLUMN finished_at INTEGER;
CREATE TRIGGER entries_finished AFTER UPDATE OF status ON library_entries WHEN NEW.status != OLD.status BEGIN
  UPDATE library_entries
     SET finished_at = CASE NEW.status WHEN 'read' THEN COALESCE(finished_at, CAST(strftime('%s', 'now') AS INTEGER))
                                       WHEN 'archived' THEN finished_at END
   WHERE id = NEW.id;
END;
