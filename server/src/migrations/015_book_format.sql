-- Bandes dessinées au format CBZ, à côté des EPUB. Les livres déjà présents sont tous des EPUB.
ALTER TABLE books ADD COLUMN format TEXT NOT NULL DEFAULT 'epub' CHECK (format IN ('epub', 'cbz'));
-- Sens de lecture d'une bande dessinée, d'après son `ComicInfo.xml` ; NULL si elle ne le dit pas.
ALTER TABLE books ADD COLUMN reading_direction TEXT CHECK (reading_direction IN ('ltr', 'rtl'));
-- 0 : la dernière correction de la fiche n'a pas pu être écrite dans le fichier (archive CBZ que l'on ne sait pas modifier).
ALTER TABLE books ADD COLUMN details_in_file INTEGER NOT NULL DEFAULT 1 CHECK (details_in_file IN (0, 1));

-- Bande dessinée corrigée au moins une fois. Le fichier reçu est intact au début du fichier actuel ; la suite, qui porte la
-- fiche corrigée, est remplacée à chaque correction.
CREATE TABLE cbz_originals (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  size    INTEGER NOT NULL,                       -- taille du fichier reçu
  details TEXT    NOT NULL                        -- JSON : fiche à l'import ; y revenir rend le fichier reçu
);

-- Écriture en cours dans un CBZ : de quoi remettre le fichier dans son état précédent. La ligne disparaît dans la transaction
-- qui enregistre la nouvelle empreinte ; trouvée au démarrage, elle signale une écriture interrompue.
CREATE TABLE cbz_writes (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  start   INTEGER NOT NULL,                       -- position de `ending` dans le fichier
  ending  BLOB    NOT NULL                        -- fin du fichier avant l'écriture, index de l'archive compris
);
