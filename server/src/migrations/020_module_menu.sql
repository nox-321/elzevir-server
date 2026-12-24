-- Entrée du module dans le menu de l'application, désactivée par défaut. Libellé vide : le nom du module.
ALTER TABLE modules ADD COLUMN menu_shown INTEGER NOT NULL DEFAULT 0 CHECK (menu_shown IN (0, 1));
ALTER TABLE modules ADD COLUMN menu_label TEXT NOT NULL DEFAULT '';
