export const BOOK_FORMATS = ['epub', 'cbz'] as const;
export type BookFormat = (typeof BOOK_FORMATS)[number];

export const READING_DIRECTIONS = ['ltr', 'rtl'] as const;
export type ReadingDirection = (typeof READING_DIRECTIONS)[number];

const MEBIBYTE = 1024 * 1024;

/** Type MIME et taille maximale de chaque format ; son nom est aussi l'extension des fichiers. */
export const FORMATS: Record<BookFormat, { mime: string; maxBytes: number }> = {
  epub: { mime: 'application/epub+zip', maxBytes: 100 * MEBIBYTE },
  cbz: { mime: 'application/vnd.comicbook+zip', maxBytes: 300 * MEBIBYTE },
};

/** Format annoncé par le nom d'un fichier, `null` pour tout autre fichier. Seul le contenu fait foi. */
export function formatFromName(fileName: string): BookFormat | null {
  return BOOK_FORMATS.find((format) => fileName.toLowerCase().endsWith(`.${format}`)) ?? null;
}

/** Taille maximale, en Mo, à annoncer pour ce fichier. */
export function maxMegabytes(fileName: string): number {
  return FORMATS[formatFromName(fileName) ?? 'cbz'].maxBytes / MEBIBYTE;
}
