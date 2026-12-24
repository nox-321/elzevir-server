-- Tome suivant automatique : réglage du compte, désactivé par défaut.
ALTER TABLE users ADD COLUMN auto_next_volume INTEGER NOT NULL DEFAULT 0 CHECK (auto_next_volume IN (0, 1));
-- 1 : livre terminé alors que le réglage était actif. Le tome suivant n'est cherché qu'une fois, qu'il ait été trouvé ou non.
ALTER TABLE library_entries ADD COLUMN next_volume_done INTEGER NOT NULL DEFAULT 0 CHECK (next_volume_done IN (0, 1));
