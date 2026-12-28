-- Envoi ciblé par liseuse (docs/SPEC-ENVOI-CIBLE.md). `library_entries.sync_enabled` reste la marque du livre : à 1 tant qu'une
-- liseuse associée l'attend. Marqué sans aucune attente ci-dessous, il va à la première liseuse servie : compte sans liseuse
-- associée, ou marque antérieure à cette migration.
CREATE TABLE book_send_targets (
  entry_id    INTEGER NOT NULL REFERENCES library_entries(id) ON DELETE CASCADE,
  token_id    INTEGER NOT NULL REFERENCES device_tokens(id) ON DELETE CASCADE, -- accès révoqué ou remplacé : l'attente disparaît
  queued_at   INTEGER,                            -- demande d'envoi, epoch en millisecondes ; NULL : n'attend pas
  received_at INTEGER,                            -- dernière réception, epoch en secondes ; NULL : jamais reçu
  PRIMARY KEY (entry_id, token_id),
  CHECK (queued_at IS NOT NULL OR received_at IS NOT NULL)
) WITHOUT ROWID;
CREATE INDEX idx_send_targets_token ON book_send_targets(token_id);

-- Envoi à « Toutes » pas encore pris par une liseuse non reconnue (mot de passe) : date, epoch en millisecondes. NULL : elle ne
-- le voit pas.
ALTER TABLE library_entries ADD COLUMN open_since INTEGER;
UPDATE library_entries SET open_since = unixepoch(added_at) * 1000 WHERE sync_enabled = 1;

-- Dans la base : un accès disparaît aussi par le déclencheur du mot de passe (022). Dernière attente retirée : plus rien à envoyer.
CREATE TRIGGER send_target_removed AFTER DELETE ON book_send_targets WHEN OLD.queued_at IS NOT NULL BEGIN
  UPDATE library_entries SET sync_enabled = 0, open_since = NULL
   WHERE id = OLD.entry_id AND sync_enabled = 1
     AND NOT EXISTS (SELECT 1 FROM book_send_targets t WHERE t.entry_id = OLD.entry_id AND t.queued_at IS NOT NULL);
END;

-- Dernier choix de liseuses, proposé par défaut : identifiants d'accès, en JSON ; NULL : toutes.
ALTER TABLE users ADD COLUMN send_choice TEXT;
