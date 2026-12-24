-- Modules installés par un administrateur. Leur code est dans `/data/modules/<id>/<folder>/`.
CREATE TABLE modules (
  id             TEXT    PRIMARY KEY,
  folder         TEXT    NOT NULL,                  -- un dossier par installation : Node garde en mémoire un fichier déjà chargé
  manifest_json  TEXT    NOT NULL,                  -- `elzevir-module.json`, vérifié
  settings_json  TEXT    NOT NULL DEFAULT '{}',     -- valeurs saisies, secrets compris
  user_id        INTEGER REFERENCES users(id) ON DELETE SET NULL, -- compte destinataire des livres
  enabled        INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  -- Témoin d'arrêt brutal, trouvé au démarrage suivant. `busy` : le module travaillait ; `recent` : il venait de démarrer.
  guard          TEXT    CHECK (guard IN ('busy', 'recent')),
  problem        TEXT,                              -- raison pour laquelle le module ne fonctionne pas (code)
  problem_detail TEXT,
  last_run_at    INTEGER,                           -- epoch en secondes
  last_run_ok    INTEGER CHECK (last_run_ok IN (0, 1)),
  installed_at   INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER))
);

CREATE TABLE module_logs (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  module_id TEXT    NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  logged_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  code      TEXT,                                   -- évènement constaté par le serveur ; NULL : message du module
  message   TEXT    NOT NULL
);
CREATE INDEX idx_module_logs_module ON module_logs(module_id, id);
