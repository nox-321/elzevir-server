import type { BookPatch, EnrichField, EnrichProposal, EnrichResult, EnrichSource, EnrichSourceStatus, EnrichValues } from './api';
import { formatPercent } from './format';
import { t } from './i18n/language';

export const SOURCE_NAMES: Record<EnrichSource, string> = { openlibrary: 'Open Library', googlebooks: 'Google Books' };

/** En dessous, une proposition n'est jamais cochée d'avance. */
export const TRUSTED_CONFIDENCE = 70;

export type EnrichChoice = EnrichField | 'cover';
export type CurrentValues = { [Field in EnrichField]: EnrichValues[Field] | null };

export function isEmptyValue(value: CurrentValues[EnrichField]): boolean {
  return value === null || value === '' || (Array.isArray(value) && value.length === 0);
}

/** Cases cochées d'avance : les champs vides dont la proposition est assez sûre. */
export function initialChoices(book: CurrentValues, result: Pick<EnrichResult, 'proposals' | 'covers'>): Set<EnrichChoice> {
  const choices = new Set<EnrichChoice>(
    result.proposals
      .filter(({ field, confidence }) => confidence >= TRUSTED_CONFIDENCE && isEmptyValue(book[field]))
      .map(({ field }) => field),
  );
  if (choices.has('series_index') && !choices.has('series') && result.proposals.some(({ field }) => field === 'series')) {
    choices.delete('series_index');
  }
  if ((result.covers[0]?.confidence ?? 0) >= TRUSTED_CONFIDENCE) choices.add('cover');
  return choices;
}

/** Coche ou décoche. Le tome proposé n'a de sens que dans la série proposée : l'un entraîne l'autre. */
export function toggleChoice(choices: ReadonlySet<EnrichChoice>, choice: EnrichChoice, proposals: readonly EnrichProposal[]): Set<EnrichChoice> {
  const next = new Set(choices);
  const hasSeries = proposals.some(({ field }) => field === 'series');
  if (next.delete(choice)) {
    if (choice === 'series') next.delete('series_index');
  } else {
    next.add(choice);
    if (choice === 'series_index' && hasSeries) next.add('series');
  }
  return next;
}

/** Modification à envoyer pour les cases cochées ; `null` s'il n'y en a pas (la couverture est envoyée à part). */
export function toEnrichPatch(choices: ReadonlySet<EnrichChoice>, proposals: readonly EnrichProposal[]): BookPatch | null {
  const kept = proposals.filter(({ field }) => choices.has(field));
  return kept.length === 0 ? null : (Object.fromEntries(kept.map(({ field, value }) => [field, value])) as BookPatch);
}

export function formatConfidence(confidence: number): string {
  const level = confidence >= 80 ? 'high' : confidence >= 60 ? 'medium' : 'low';
  return t(`enrich.confidence.${level}`, { percent: formatPercent(confidence) });
}

/** « trouvé par l'ISBN », « indisponible (trop lent à répondre) »… */
export function formatSourceState({ state, reason, match }: Pick<EnrichSourceStatus, 'state' | 'reason' | 'match'>): string {
  switch (state) {
    case 'ok':
      return match ? t(`enrich.match.${match}`) : t('enrich.found');
    case 'empty':
      return t('enrich.empty');
    case 'not_configured':
      return t('enrich.notConfigured');
    case 'unavailable':
      return t(`enrich.unavailable.${reason ?? 'error'}`);
  }
}
