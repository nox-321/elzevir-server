import { useState, type FormEvent, type ReactNode } from 'react';
import type { BulkChanges, SeriesSummary } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { useKnownTags } from '../useKnownTags';
import { Modal } from './Modal';
import { TagsInput } from './TagsInput';

type FieldName = 'authors' | 'series' | 'language';
const FIELDS: readonly FieldName[] = ['authors', 'series', 'language'];

interface BulkEditDialogProps {
  /** Livres que ce compte peut modifier. */
  count: number;
  /** Livres d'un autre compte, laissés de côté. */
  skipped: number;
  seriesList: readonly SeriesSummary[];
  onSubmit: (changes: BulkChanges) => void;
  onClose: () => void;
}

/** Correction commune à plusieurs livres. Seuls les champs cochés changent ; vide, la série ou la langue est effacée. */
export function BulkEditDialog({ count, skipped, seriesList, onSubmit, onClose }: BulkEditDialogProps) {
  const t = useTranslate();
  const known = useKnownTags();
  const [checked, setChecked] = useState<Record<FieldName, boolean>>({ authors: false, series: false, language: false });
  const [values, setValues] = useState<Record<FieldName, string>>({ authors: '', series: '', language: '' });
  const [added, setAdded] = useState<string[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);

  const authors = values.authors.split(/[;\n]/).map((name) => name.trim()).filter(Boolean);
  const changes: BulkChanges = {
    ...(checked.authors && authors.length > 0 ? { authors } : {}),
    ...(checked.series ? { series: values.series.trim() || null } : {}),
    ...(checked.language ? { language: values.language.trim() || null } : {}),
    ...(added.length > 0 ? { add_tags: added } : {}),
    ...(removed.length > 0 ? { remove_tags: removed } : {}),
  };
  const nothing = Object.keys(changes).length === 0 || (checked.authors && authors.length === 0);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!nothing) onSubmit(changes);
  }

  function type(name: FieldName, value: string) {
    setValues((prev) => ({ ...prev, [name]: value }));
    if (value !== '') setChecked((prev) => ({ ...prev, [name]: true }));
  }

  const hints: Record<FieldName, ReactNode> = {
    authors: t('bulkEdit.authorsHint'),
    series: t(checked.series && values.series.trim() === '' ? 'bulkEdit.seriesCleared' : 'bulkEdit.seriesHint'),
    language: t(checked.language && values.language.trim() === '' ? 'bulkEdit.languageCleared' : 'bulkEdit.languageHint'),
  };

  return (
    <Modal title={t('bulkEdit.title', { count })} onClose={onClose}>
      <form className="bulk-edit" onSubmit={handleSubmit} noValidate>
        <p className="muted">{t('bulkEdit.intro')}</p>
        {skipped > 0 && <p className="muted">{t('selection.skipped', { count: skipped })}</p>}
        {FIELDS.map((name) => (
          <div key={name} className="bulk-edit-field">
            <input
              type="checkbox"
              id={`bulk-check-${name}`}
              aria-label={t('bulkEdit.change', { field: t(`bulkEdit.${name}`) })}
              checked={checked[name]}
              onChange={(event) => {
                const next = event.target.checked;
                setChecked((prev) => ({ ...prev, [name]: next }));
              }}
            />
            <div className="field">
              <label htmlFor={`bulk-${name}`}>{t(`bulkEdit.${name}`)}</label>
              <input
                type="text"
                id={`bulk-${name}`}
                list={name === 'series' ? 'bulk-series-list' : undefined}
                autoCapitalize={name === 'language' ? 'none' : undefined}
                aria-describedby={`bulk-hint-${name}`}
                value={values[name]}
                onChange={(event) => type(name, event.target.value)}
              />
              <p id={`bulk-hint-${name}`} className="field-hint">
                {hints[name]}
              </p>
            </div>
          </div>
        ))}
        <datalist id="bulk-series-list">
          {seriesList.map(({ series }) => (
            <option key={series} value={series} />
          ))}
        </datalist>
        <TagsInput id="bulk-add-tags" label={t('bulkEdit.addTags')} tags={added} onChange={setAdded} known={known} />
        <TagsInput id="bulk-remove-tags" label={t('bulkEdit.removeTags')} tags={removed} onChange={setRemoved} known={known} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={nothing}>
            {t('bulkEdit.submit', { count })}
          </button>
        </div>
      </form>
    </Modal>
  );
}
