import type { Author } from '../epub/types.js';

export const ENRICH_SOURCES = ['openlibrary', 'googlebooks'] as const;
/** Sources interrogées, par ordre de préférence à confiance égale. */
export type EnrichSource = (typeof ENRICH_SOURCES)[number];

/** Ce qui est cherché, tiré de la fiche actuelle. */
export interface BookQuery {
  title: string;
  authors: Author[];
  series: string | null;
  series_index: number | null;
  language: string | null;
  isbn: string | null;
}

/** Notice d'une source, nettoyée mais pas encore rapprochée du livre. */
export interface Candidate {
  title: string;
  subtitle: string | null;
  authors: string[];
  language: string | null;
  /** ISBN valides de la notice, sous forme d'ISBN-13. */
  isbns: string[];
  publisher: string | null;
  publishedDate: string | null;
  description: string | null;
  coverUrl: string | null;
}

export type MatchKind = 'isbn' | 'title_author' | 'title';

/** Notice retenue pour un livre, telle que gardée en cache. */
export interface SourceMatch {
  kind: MatchKind;
  /** Confiance dans l'œuvre, de 0 à 100. */
  confidence: number;
  title: string;
  series: string | null;
  seriesIndex: number | null;
  seriesConfidence: number;
  authors: string[];
  language: string | null;
  isbn: string | null;
  publisher: string | null;
  publishedDate: string | null;
  description: string | null;
  coverUrl: string | null;
}

export interface ProposalValues {
  title: string;
  authors: Author[];
  series: string;
  series_index: number;
  language: string;
  isbn: string;
  publisher: string;
  published_date: string;
  description: string;
}

export type ProposalField = keyof ProposalValues;

export type Proposal = {
  [Field in ProposalField]: { field: Field; value: ProposalValues[Field]; source: EnrichSource; confidence: number };
}[ProposalField];

export interface CoverProposal {
  source: EnrichSource;
  confidence: number;
}

/** Motif d'une panne : délai dépassé, quota atteint, accès refusé, réponse illisible, ou autre échec. */
export type FailureReason = 'timeout' | 'quota' | 'refused' | 'invalid' | 'error';

export interface SourceStatus {
  source: EnrichSource;
  state: 'ok' | 'empty' | 'unavailable' | 'not_configured';
  /** Renseigné si `state` vaut `unavailable`. */
  reason: FailureReason | null;
  match: MatchKind | null;
  /** Date (SQL, UTC) de la réponse utilisée ; `null` si aucune. */
  fetched_at: string | null;
  cached: boolean;
}

export interface EnrichResult {
  proposals: Proposal[];
  /** Couvertures possibles, la meilleure d'abord ; toujours vide si le livre en a déjà une. */
  covers: CoverProposal[];
  sources: SourceStatus[];
}
