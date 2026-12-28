import type { SeriesSummary } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { countGaps, formatGaps } from '../series';

interface SeriesGapsProps {
  series: SeriesSummary;
  onIgnore: (ignored: boolean) => void;
}

/** Tomes manquants de la série affichée. */
export function SeriesGaps({ series: { missing, ignored }, onIgnore }: SeriesGapsProps) {
  const t = useTranslate();
  if (missing.length === 0 && !ignored) return null;
  return (
    <div className="series-gaps">
      <p>{ignored ? t('gaps.ignored') : t('gaps.missing', { count: countGaps(missing), volumes: formatGaps(missing) })}</p>
      <button type="button" id="series-gaps-btn" className="btn" onClick={() => onIgnore(!ignored)}>
        {t(ignored ? 'gaps.show' : 'gaps.ignore')}
      </button>
    </div>
  );
}
