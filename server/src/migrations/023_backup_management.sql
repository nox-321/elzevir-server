-- Sauvegardes de liseuse gérées depuis le site : nom libre, épingle. Une sauvegarde épinglée échappe à la rotation.
-- Table refaite pour AUTOINCREMENT : depuis qu'on peut supprimer la dernière, son identifiant ne doit pas resservir.
CREATE TABLE device_backups_new (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device           TEXT    NOT NULL,
  koreader_version TEXT    NOT NULL,
  content          TEXT    NOT NULL,    -- document complet, en JSON
  size             INTEGER NOT NULL,    -- taille de `content` en octets
  created_at       INTEGER NOT NULL,    -- epoch en secondes
  identified_id    INTEGER REFERENCES devices(id), -- NULL pour ce qu'envoie un ancien module, connu par le seul nom `device`
  label            TEXT,                -- nom donné sur le site
  pinned           INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1))
);
INSERT INTO device_backups_new (id, user_id, device, koreader_version, content, size, created_at, identified_id)
  SELECT id, user_id, device, koreader_version, content, size, created_at, identified_id FROM device_backups;
DROP TABLE device_backups;
ALTER TABLE device_backups_new RENAME TO device_backups;
CREATE INDEX idx_device_backups_user ON device_backups(user_id, device);
CREATE INDEX idx_device_backups_identified ON device_backups(identified_id);

-- Sauvegarde du serveur entier (docs/SPEC-SAUVEGARDE-SERVEUR.md) : réglages et résultat de la copie automatique, sur une seule ligne.
CREATE TABLE server_backup_settings (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  schedule        TEXT    NOT NULL DEFAULT 'off' CHECK (schedule IN ('off', 'daily', 'weekly')),
  keep            INTEGER NOT NULL DEFAULT 3 CHECK (keep BETWEEN 1 AND 30),
  books           INTEGER NOT NULL DEFAULT 1 CHECK (books IN (0, 1)),
  last_success_at INTEGER,              -- epoch en secondes, comme les suivantes
  last_failure_at INTEGER,              -- NULL dès qu'une copie réussit
  last_failure    TEXT                  -- raison (code)
);
INSERT INTO server_backup_settings (id) VALUES (1);
