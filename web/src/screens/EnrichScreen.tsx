import { useEffect, useRef, useState } from 'react';
import { ApiError, api, formatError, type BookDetail, type EnrichCover, type EnrichProposal, type EnrichResult } from '../api';
import { BackIcon, SearchIcon } from '../components/Icons';
import {
  SOURCE_NAMES,
  formatConfidence,
  formatSourceState,
  initialChoices,
  isEmptyValue,
  toEnrichPatch,
  toggleChoice,
  type CurrentValues,
  type EnrichChoice,
} from '../enrich';
import { focusById } from '../focus';
import { formatAuthors, formatLanguage, formatPublishedDate, formatSqlDate } from '../format';
import { RichText } from '../i18n/RichText';
import { useTranslate } from '../i18n/useTranslate';
import { useBookDetail } from '../useBookDetail';

interface EnrichScreenProps {
  bookId: number;
  onCancel: () => void;
  /** `coverError` : les champs sont enregistrés, mais pas la couverture. */
  onApplied: (coverError: string | null) => void;
  onUnauthorized: () => void;
}

export function EnrichScreen({ bookId, onCancel, onApplied, onUnauthorized }: EnrichScreenProps) {
  const t = useTranslate();
  const { book, error, reload } = useBookDetail(bookId, onUnauthorized);

  return (
    <div className="edit">
      <header className="edit-head">
        <button type="button" className="btn-plain" aria-label={t('enrich.back')} onClick={onCancel}>
          <BackIcon size={24} />
        </button>
        <h1>{t('book.enrich')}</h1>
      </header>

      {error ? (
        <div className="load-error">
          <p className="form-error" role="alert">
            {error}
          </p>
          <button type="button" className="btn" onClick={reload}>
            {t('common.retry')}
          </button>
        </div>
      ) : book && !book.can_edit ? (
        <p className="muted">{t('detail.received')}</p>
      ) : book?.format === 'cbz' ? (
        <p className="muted">{t('enrich.comic')}</p>
      ) : book ? (
        <EnrichForm key={book.id} book={book} onCancel={onCancel} onApplied={onApplied} onUnauthorized={onUnauthorized} />
      ) : (
        <p className="muted">{t('book.loading')}</p>
      )}
    </div>
  );
}

type Task = 'search' | 'apply' | null;

function EnrichForm({ book, onCancel, onApplied, onUnauthorized }: Omit<EnrichScreenProps, 'bookId'> & { book: BookDetail }) {
  const t = useTranslate();
  const [result, setResult] = useState<EnrichResult | null>(null);
  const [choices, setChoices] = useState<ReadonlySet<EnrichChoice>>(new Set());
  const [coverLost, setCoverLost] = useState(false);
  const [task, setTask] = useState<Task>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function fail(err: unknown) {
    if (!mountedRef.current) return;
    if (err instanceof ApiError && err.status === 401) {
      onUnauthorized();
      return;
    }
    setTask(null);
    setError(formatError(err));
  }

  async function search(refresh: boolean) {
    setTask('search');
    setError(null);
    try {
      const found = await api.enrichBook(book.id, refresh);
      if (!mountedRef.current) return;
      setResult(found);
      setCoverLost(false);
      setChoices(initialChoices(book, found));
      setTask(null);
      focusById('enrich-results');
    } catch (err) {
      fail(err);
    }
  }

  async function apply({ proposals, covers }: EnrichResult) {
    const patch = toEnrichPatch(choices, proposals);
    const cover = choices.has('cover') ? covers[0] : undefined;
    setTask('apply');
    setError(null);
    let coverError: string | null = null;
    try {
      if (patch) await api.updateBook(book.id, patch);
      if (cover) {
        try {
          await api.applyEnrichCover(book.id, cover.source);
        } catch (err) {
          if (!patch || (err instanceof ApiError && err.status === 401)) throw err;
          coverError = formatError(err);
        }
      }
      if (mountedRef.current) onApplied(coverError);
    } catch (err) {
      fail(err);
    }
  }

  /** L'aperçu n'a pas pu être chargé : on passe à la couverture de l'autre source, non cochée si elle est moins sûre. */
  function dropCover() {
    if (!result) return;
    const covers = result.covers.slice(1);
    setResult({ ...result, covers });
    setCoverLost(covers.length === 0);
    setChoices((prev) => {
      const next = new Set(prev);
      if (!initialChoices(book, { proposals: [], covers }).has('cover')) next.delete('cover');
      return next;
    });
  }

  const toggle = (choice: EnrichChoice) => setChoices((prev) => toggleChoice(prev, choice, result?.proposals ?? []));
  const cover = result?.covers[0];
  const count = choices.size;

  return (
    <div className="edit-form">
      <div className="enrich-intro">
        <p className="muted">{t('enrich.intro')}</p>

        {result && (
          <ul className="enrich-sources">
            {result.sources.map((status) => (
              <li key={status.source}>
                <RichText text={t('enrich.source', { source: SOURCE_NAMES[status.source], state: formatSourceState(status) })} />
                {status.cached && status.fetched_at && (
                  <span className="muted">
                    {' '}
                    {t('enrich.cachedAt', { date: formatSqlDate(status.fetched_at, 'numeric') })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        <button
          type="button"
          className={`btn ${result ? '' : 'btn-primary'}`}
          disabled={task !== null}
          onClick={() => void search(result !== null)}
        >
          <SearchIcon />
          {t(task === 'search' ? 'enrich.searching' : result ? 'enrich.refresh' : 'enrich.search')}
        </button>
      </div>

      {result && (
        <fieldset className="enrich-list" id="enrich-results" tabIndex={-1} disabled={task !== null}>
          <legend className="sr-only">{t('enrich.proposals')}</legend>
          {coverLost && (
            <p className="muted" role="status">
              {t('enrich.coverLost')}
            </p>
          )}
          {result.proposals.length === 0 && !cover && !coverLost && (
            <p className="muted" role="status">
              {t(result.sources.some(({ state }) => state === 'ok') ? 'enrich.nothingToAdd' : 'enrich.noProposal')}
            </p>
          )}
          {cover && (
            <CoverItem
              key={cover.source}
              bookId={book.id}
              cover={cover}
              checked={choices.has('cover')}
              onToggle={() => toggle('cover')}
              onBroken={dropCover}
            />
          )}
          {result.proposals.map((proposal) => (
            <ProposalItem
              key={proposal.field}
              proposal={proposal}
              current={book[proposal.field]}
              checked={choices.has(proposal.field)}
              onToggle={() => toggle(proposal.field)}
            />
          ))}
        </fieldset>
      )}

      {(result !== null || error) && (
        <div className="edit-bar">
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button type="button" className="btn" disabled={task === 'apply'} onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={task !== null || result === null || count === 0}
            onClick={() => result && void apply(result)}
          >
            {task === 'apply' ? t('common.saving') : count > 0 ? t('enrich.applyCount', { count }) : t('enrich.apply')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Valeur affichée comme texte : rien de ce que renvoient les sources n'est interprété. */
function formatValue(field: EnrichProposal['field'], value: CurrentValues[EnrichProposal['field']]): string {
  if (Array.isArray(value)) return formatAuthors(value);
  if (field === 'published_date') return formatPublishedDate(String(value));
  return field === 'language' ? formatLanguage(String(value)) : String(value);
}

interface ProposalItemProps {
  proposal: EnrichProposal;
  current: CurrentValues[EnrichProposal['field']];
  checked: boolean;
  onToggle: () => void;
}

const LONG_TEXT = 220;

function ProposalItem({ proposal, current, checked, onToggle }: ProposalItemProps) {
  const t = useTranslate();
  const [expanded, setExpanded] = useState(false);
  const { field, source, confidence } = proposal;
  const value = formatValue(field, proposal.value);
  const before = isEmptyValue(current) ? null : formatValue(field, current);
  const long = value.length > LONG_TEXT || (before?.length ?? 0) > LONG_TEXT;
  const clamp = long && !expanded ? ' enrich-clamped' : '';

  return (
    <div className="card enrich-item">
      <label className="enrich-choice">
        <input type="checkbox" checked={checked} onChange={onToggle} />
        <span className="enrich-text">
          <span className="enrich-name">{t(`field.${field}`)}</span>
          <span className={`enrich-current${clamp}`}>
            {before === null ? t('enrich.currentEmpty') : t('enrich.current', { value: before })}
          </span>
          <span className={`enrich-value${clamp}`}>{value}</span>
          <Origin source={source} confidence={confidence} />
        </span>
      </label>
      {long && (
        <button type="button" className="btn-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t(expanded ? 'enrich.collapse' : 'enrich.expand')}
        </button>
      )}
    </div>
  );
}

interface CoverItemProps {
  bookId: number;
  cover: EnrichCover;
  checked: boolean;
  onToggle: () => void;
  onBroken: () => void;
}

function CoverItem({ bookId, cover, checked, onToggle, onBroken }: CoverItemProps) {
  const t = useTranslate();
  return (
    <div className="card enrich-item">
      <label className="enrich-choice">
        <input type="checkbox" checked={checked} onChange={onToggle} />
        <span className="enrich-text">
          <span className="enrich-name">{t('enrich.cover')}</span>
          <span className="enrich-current">{t('enrich.noCurrentCover')}</span>
          <img src={api.enrichCoverUrl(bookId, cover.source)} alt={t('enrich.coverAlt')} className="enrich-cover" onError={onBroken} />
          <Origin source={cover.source} confidence={cover.confidence} />
        </span>
      </label>
    </div>
  );
}

function Origin({ source, confidence }: EnrichCover) {
  return (
    <span className="enrich-origin">
      {SOURCE_NAMES[source]} · {formatConfidence(confidence)}
    </span>
  );
}
