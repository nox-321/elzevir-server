import type { BookFormat, BookStatus, DeviceFilter, SeriesSummary, ShareFilter, ShelfSummary } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import type { ViewMode } from './BookCard';
import { ViewToggle } from './ViewToggle';

export const STATUS_PILLS: readonly BookStatus[] = ['reading', 'to_read', 'read'];

interface FilterPanelProps {
  status: BookStatus | null;
  onStatusChange: (status: BookStatus | null) => void;
  onlyMarked: boolean;
  onOnlyMarkedChange: (onlyMarked: boolean) => void;
  /** `undefined` : aucun inventaire reçu. */
  device: DeviceFilter | null | undefined;
  onDeviceChange: (device: DeviceFilter | null) => void;
  /** `undefined` : bibliothèque commune, rien n'y est partagé. */
  share: ShareFilter | null | undefined;
  onShareChange: (share: ShareFilter | null) => void;
  format: BookFormat | null;
  onFormatChange: (format: BookFormat | null) => void;
  series: string;
  seriesList: readonly SeriesSummary[];
  onSeriesChange: (series: string) => void;
  shelfId: number | null;
  shelves: readonly ShelfSummary[];
  onShelfChange: (shelfId: number | null) => void;
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;
  /** Nombre de livres trouvés ; `null` pendant le chargement. */
  resultCount: number | null;
  onReset: () => void;
  onClose: () => void;
}

export function Pill({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button type="button" className="pill" aria-pressed={active} onClick={onClick}>
      {children}
    </button>
  );
}

/** Volet de filtres dans la page. Chaque choix s'applique aussitôt. */
export function FilterPanel(props: FilterPanelProps) {
  const t = useTranslate();
  return (
    <section className="card filter-panel" aria-label={t('filters.title')}>
      <div className="filter-group" role="group" aria-labelledby="filter-status">
        <h2 id="filter-status">{t('filters.status')}</h2>
        <div className="pill-wrap">
          <Pill active={props.status === null} onClick={() => props.onStatusChange(null)}>
            {t('filters.all')}
          </Pill>
          {[...STATUS_PILLS, 'archived' as const].map((status) => (
            <Pill key={status} active={props.status === status} onClick={() => props.onStatusChange(status)}>
              {t(`status.${status}`)}
            </Pill>
          ))}
        </div>
      </div>

      <div className="filter-group" role="group" aria-labelledby="filter-device">
        <h2 id="filter-device">{t('filters.device')}</h2>
        <div className="pill-wrap">
          <Pill active={!props.onlyMarked} onClick={() => props.onOnlyMarkedChange(false)}>
            {t('filters.anyDevice')}
          </Pill>
          <Pill active={props.onlyMarked} onClick={() => props.onOnlyMarkedChange(true)}>
            {t('filters.marked')}
          </Pill>
        </div>
      </div>

      {props.device !== undefined && (
        <div className="filter-group" role="group" aria-labelledby="filter-presence">
          <h2 id="filter-presence">{t('filters.presence')}</h2>
          <div className="pill-wrap">
            {([null, 'present', 'absent'] as const).map((device) => (
              <Pill key={device ?? 'any'} active={props.device === device} onClick={() => props.onDeviceChange(device)}>
                {t(`filters.presence.${device ?? 'any'}`)}
              </Pill>
            ))}
          </div>
        </div>
      )}

      {props.share !== undefined && (
        <div className="filter-group" role="group" aria-labelledby="filter-share">
          <h2 id="filter-share">{t('filters.share')}</h2>
          <div className="pill-wrap">
            {([null, 'received', 'given'] as const).map((share) => (
              <Pill key={share ?? 'any'} active={props.share === share} onClick={() => props.onShareChange(share)}>
                {t(`filters.share.${share ?? 'any'}`)}
              </Pill>
            ))}
          </div>
        </div>
      )}

      <div className="filter-group" role="group" aria-labelledby="filter-format">
        <h2 id="filter-format">{t('filters.format')}</h2>
        <div className="pill-wrap">
          <Pill active={props.format === null} onClick={() => props.onFormatChange(null)}>
            {t('filters.all')}
          </Pill>
          {(['epub', 'cbz'] as const).map((format) => (
            <Pill key={format} active={props.format === format} onClick={() => props.onFormatChange(format)}>
              {t(`format.${format}`)}
            </Pill>
          ))}
        </div>
      </div>

      <div className="filter-group">
        <label htmlFor="series-filter">{t('filters.series')}</label>
        <select id="series-filter" value={props.series} onChange={(event) => props.onSeriesChange(event.target.value)}>
          <option value="">{t('filters.allSeries')}</option>
          {props.seriesList.map((entry) => (
            <option key={entry.series} value={entry.series}>
              {entry.series} ({entry.count})
            </option>
          ))}
        </select>
      </div>

      <div className="filter-group">
        <label htmlFor="shelf-filter">{t('filters.shelf')}</label>
        <select
          id="shelf-filter"
          value={props.shelfId === null ? '' : String(props.shelfId)}
          onChange={(event) => props.onShelfChange(event.target.value === '' ? null : Number(event.target.value))}
        >
          <option value="">{t('filters.allShelves')}</option>
          {props.shelves.map((shelf) => (
            <option key={shelf.id} value={String(shelf.id)}>
              {shelf.name} ({shelf.book_count})
            </option>
          ))}
        </select>
      </div>

      <div className="filter-group">
        <h2>{t('view.label')}</h2>
        <ViewToggle view={props.view} onChange={props.onViewChange} />
      </div>

      <div className="filter-actions">
        <button type="button" className="btn" onClick={props.onReset}>
          {t('filters.reset')}
        </button>
        <button type="button" className="btn btn-primary" onClick={props.onClose}>
          <span aria-live="polite">
            {props.resultCount === null ? t('filters.show') : t('filters.showCount', { count: props.resultCount })}
          </span>
        </button>
      </div>
    </section>
  );
}
