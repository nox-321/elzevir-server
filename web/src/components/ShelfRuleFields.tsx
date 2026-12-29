import { BOOK_STATUS_LIST, type BookFormat, type BookStatus, type ShelfRule } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { useKnownTags } from '../useKnownTags';
import { TagsInput } from './TagsInput';

interface ShelfRuleFieldsProps {
  /** Préfixe des identifiants, pour deux formulaires sur la même page. */
  id: string;
  rule: ShelfRule;
  onChange: (rule: ShelfRule) => void;
}

const RATINGS = [5, 4, 3, 2, 1] as const;

/** Critères d'une étagère automatique : un livre doit répondre à tous ceux qui sont remplis. */
export function ShelfRuleFields({ id, rule, onChange }: ShelfRuleFieldsProps) {
  const t = useTranslate();
  const known = useKnownTags();

  function set<Key extends keyof ShelfRule>(key: Key, value: ShelfRule[Key] | null) {
    const { [key]: _previous, ...rest } = rule;
    onChange(value === null || value === '' ? rest : { ...rest, [key]: value });
  }

  return (
    <fieldset className="shelf-rule">
      <legend>{t('shelves.ruleIntro')}</legend>
      <TagsInput id={`${id}-tags`} label={t('shelves.ruleTags')} tags={rule.tags ?? []} onChange={(tags) => set('tags', tags.length > 0 ? tags : null)} known={known} />
      <div className="form-grid">
        {(['author', 'series', 'language'] as const).map((name) => (
          <label key={name} className="field">
            <span>{t(`shelves.rule.${name}`)}</span>
            <input type="text" autoCapitalize={name === 'language' ? 'none' : undefined} value={rule[name] ?? ''} onChange={(event) => set(name, event.target.value)} />
          </label>
        ))}
        <label className="field">
          <span>{t('filters.status')}</span>
          <select value={rule.status ?? ''} onChange={(event) => set('status', (event.target.value as BookStatus) || null)}>
            <option value="">{t('shelves.ruleAny')}</option>
            {BOOK_STATUS_LIST.map((status) => (
              <option key={status} value={status}>
                {t(`status.${status}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('filters.format')}</span>
          <select value={rule.format ?? ''} onChange={(event) => set('format', (event.target.value as BookFormat) || null)}>
            <option value="">{t('shelves.ruleAny')}</option>
            {(['epub', 'cbz'] as const).map((format) => (
              <option key={format} value={format}>
                {t(`format.${format}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('shelves.ruleRating')}</span>
          <select value={rule.rating ?? ''} onChange={(event) => set('rating', event.target.value === '' ? null : Number(event.target.value))}>
            <option value="">{t('shelves.ruleAny')}</option>
            {RATINGS.map((rating) => (
              <option key={rating} value={rating}>
                {t('review.stars', { count: rating })}
              </option>
            ))}
          </select>
        </label>
      </div>
    </fieldset>
  );
}
