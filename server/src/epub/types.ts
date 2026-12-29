export interface Author {
  name: string;
  file_as: string;
}

export interface OpfCreator {
  name: string;
  fileAs: string | null;
  role: string | null;
}

export interface OpfSeries {
  name: string;
  index: number | null;
}

/** Métadonnées extraites d'un OPF, avant normalisation. */
export interface OpfMetadata {
  title: string | null;
  creators: OpfCreator[];
  language: string | null;
  /** ISBN nettoyé (sans préfixe ni tirets), `null` si absent ou invalide. */
  isbn: string | null;
  publisher: string | null;
  date: string | null;
  description: string | null;
  /** Sujets, tels qu'écrits. */
  subjects?: string[];
  series: OpfSeries | null;
  /** Valeur brute du `href` de la couverture dans le manifeste (relative à l'OPF). */
  coverHref: string | null;
  /** Identifiant Elzevir (UUID) que le fichier porte déjà. */
  elzevirId?: string | null;
}

/**
 * Modifications à appliquer à l'OPF. Une clé absente (`undefined`) laisse les nœuds intacts ;
 * `null` supprime le nœud correspondant.
 */
export interface OpfEdits {
  title?: string;
  authors?: Author[];
  language?: string | null;
  isbn?: string | null;
  publisher?: string | null;
  publishedDate?: string | null;
  description?: string | null;
  /** Étiquettes voulues : seuls changent les sujets ajoutés, retirés ou réécrits. */
  tags?: string[];
  series?: OpfSeries | null;
  /** Identifiant Elzevir (UUID), ajouté aux identifiants du livre. */
  elzevirId?: string;
}

/** Métadonnées normalisées prêtes à être enregistrées en base. */
export interface NormalizedBook {
  title: string;
  sortTitle: string;
  authors: Author[];
  series: string | null;
  seriesIndex: number | null;
  language: string | null;
  isbn: string | null;
  publisher: string | null;
  publishedDate: string | null;
  description: string | null;
  tags: string[];
}

/** Dossiers et dépôt nécessaires aux pipelines d'import et d'édition. */
export interface EpubContext {
  tmpDir: string;
  booksDir: string;
  coversDir: string;
  books: import('../repos/books.js').BooksRepo;
}
