import { useTranslate } from '../i18n/useTranslate';
import type { ViewMode } from './BookCard';
import { GridIcon, ListIcon } from './Icons';

interface ViewToggleProps {
  view: ViewMode;
  onChange: (view: ViewMode) => void;
}

const VIEWS = [
  { value: 'grid', label: 'view.grid', ariaLabel: 'view.gridLabel', Icon: GridIcon },
  { value: 'list', label: 'view.list', ariaLabel: 'view.listLabel', Icon: ListIcon },
] as const;

export function ViewToggle({ view, onChange }: ViewToggleProps) {
  const t = useTranslate();
  return (
    <div className="segmented" role="group" aria-label={t('view.label')}>
      {VIEWS.map(({ value, label, ariaLabel, Icon }) => (
        <button
          key={value}
          type="button"
          className="segmented-btn"
          aria-label={t(ariaLabel)}
          aria-pressed={view === value}
          onClick={() => onChange(value)}
        >
          <Icon size={18} />
          <span className="view-toggle-label">{t(label)}</span>
        </button>
      ))}
    </div>
  );
}
