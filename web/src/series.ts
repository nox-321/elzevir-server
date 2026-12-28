import type { SeriesSummary } from './api';
import { formatNumber } from './format';
import { t } from './i18n/language';

/** « 2, 5 à 7 ». */
export function formatGaps(missing: SeriesSummary['missing']): string {
  return missing.map(([from, to]) => (from === to ? formatNumber(from) : t('gaps.range', { from: formatNumber(from), to: formatNumber(to) }))).join(', ');
}

export function countGaps(missing: SeriesSummary['missing']): number {
  return missing.reduce((sum, [from, to]) => sum + to - from + 1, 0);
}
