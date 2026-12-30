-- Guide « Pour commencer » : pour l'administrateur d'un serveur neuf. Une bibliothèque déjà remplie n'est pas dérangée.
ALTER TABLE users ADD COLUMN show_guide INTEGER NOT NULL DEFAULT 0 CHECK (show_guide IN (0, 1));
UPDATE users SET show_guide = 1 WHERE role = 'admin' AND NOT EXISTS (SELECT 1 FROM books);
-- 1 dès que le compte a ouvert l'application installée sur un téléphone ou une tablette.
ALTER TABLE users ADD COLUMN app_installed INTEGER NOT NULL DEFAULT 0 CHECK (app_installed IN (0, 1));
