-- Jetons des programmes qui déposent des livres (`POST /provider/v1/books`). Seule l'empreinte SHA-256 est gardée.
CREATE TABLE provider_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,   -- jamais réattribué : une page ouverte ne révoque pas un autre jeton
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT    NOT NULL,
  token_sha256 TEXT    NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  last_used_at INTEGER
);
CREATE INDEX idx_provider_tokens_user ON provider_tokens(user_id);
