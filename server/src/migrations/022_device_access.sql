-- Association d'une liseuse par code (docs/SPEC-APPAIRAGE.md). Rien ici ne permet de se connecter : seules des empreintes sont gardées.

-- Demandes en cours, dix minutes au plus. Une ligne disparaît dès que la liseuse a reçu son accès.
CREATE TABLE device_pairings (
  id          INTEGER PRIMARY KEY,
  code_hmac   TEXT    NOT NULL UNIQUE,            -- HMAC : une empreinte simple d'un code si court se retrouverait par essais
  poll_sha256 TEXT    NOT NULL UNIQUE,
  device_id   TEXT    NOT NULL,                   -- 32 chiffres hexadécimaux, en minuscules
  name        TEXT    NOT NULL,
  model       TEXT    NOT NULL,
  expires_at  INTEGER NOT NULL,                   -- epoch en secondes
  user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE -- compte qui a confirmé ; NULL : en attente
);
CREATE INDEX idx_device_pairings_expiry ON device_pairings(expires_at);
CREATE INDEX idx_device_pairings_user ON device_pairings(user_id);

-- Accès propres à chaque liseuse : catalogue, `/device/` et kosync.
CREATE TABLE device_tokens (
  id              INTEGER PRIMARY KEY AUTOINCREMENT, -- jamais réattribué : une page ouverte ne révoque pas un autre accès
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id       TEXT    NOT NULL,
  name            TEXT    NOT NULL,
  model           TEXT    NOT NULL,
  token_sha256    TEXT    NOT NULL UNIQUE,
  sync_key_sha256 TEXT    NOT NULL UNIQUE,           -- SHA-256 du MD5 du jeton, que la liseuse envoie à kosync
  created_at      INTEGER NOT NULL,                  -- epoch en secondes
  last_used_at    INTEGER,
  UNIQUE (user_id, device_id)
);

-- Dans la base, pour qu'aucune façon de changer un mot de passe ne l'oublie. Une demande confirmée mais pas encore
-- récupérée est annulée aussi.
CREATE TRIGGER device_access_password_changed AFTER UPDATE OF password_hash ON users
WHEN NEW.password_hash IS NOT OLD.password_hash BEGIN
  DELETE FROM device_tokens WHERE user_id = NEW.id;
  DELETE FROM device_pairings WHERE user_id = NEW.id;
END;
