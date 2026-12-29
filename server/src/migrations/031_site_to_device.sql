-- Étagères, « lu » et note du site reportés sur les liseuses.
ALTER TABLE users ADD COLUMN shelves_to_device INTEGER NOT NULL DEFAULT 1 CHECK (shelves_to_device IN (0, 1));
ALTER TABLE users ADD COLUMN marks_to_device INTEGER NOT NULL DEFAULT 1 CHECK (marks_to_device IN (0, 1));

-- Livre marqué « lu », ou terminé dans le lecteur web (epoch en secondes) ; NULL s'il n'est pas lu, ou l'a été sur une liseuse.
ALTER TABLE library_entries ADD COLUMN read_on_site_at INTEGER;
UPDATE library_entries SET read_on_site_at = finished_at WHERE status = 'read' AND status_source = 'manual';

-- Quand la note reçue de cette liseuse a changé ; NULL si elle n'en a jamais donné, ou si on l'ignore. C'est le cas de celles déjà
-- reçues : là où le site en a une autre, saisie chez lui, elle est plus récente ou l'avait emporté au premier envoi.
ALTER TABLE device_reviews ADD COLUMN rating_at INTEGER;
