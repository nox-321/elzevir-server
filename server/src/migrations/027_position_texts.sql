-- Début de la page où en est une liseuse, sans espaces superflus : retrouve l'endroit quand sa position ne se convertit pas.
-- Ne vaut que pour la position kosync de même `progress`.
CREATE TABLE position_texts (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document    TEXT    NOT NULL,                   -- MD5 partiel du fichier, en minuscules
  device_id   TEXT    NOT NULL,
  progress    TEXT    NOT NULL,
  text        TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL,                   -- epoch en secondes
  PRIMARY KEY (user_id, document, device_id)
) WITHOUT ROWID;
