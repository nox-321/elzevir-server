import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import { ApiError, api, formatError, type MetadataProposal, type MetadataProposalGroup } from '../api';
import type { Notify } from '../components/Notice';
import { focusById } from '../focus';
import { formatLanguage, formatMoment, formatNumber } from '../format';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { bookPath } from '../routes';

interface CorrectionsScreenProps {
  onNavigate: (path: string) => void;
  notify: Notify;
  onUnauthorized: () => void;
}

type Action = 'accept' | 'ignore';

/** Modifications faites sur les liseuses : rien n'est repris dans la fiche sans être accepté ici. `<bdi>` : le nom vient de la liseuse. */
export function CorrectionsScreen({ onNavigate, notify, onUnauthorized }: CorrectionsScreenProps) {
  const t = useTranslate();
  const language = useLanguage();
  const [groups, setGroups] = useState<MetadataProposalGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setGroups(await api.listMetadataProposals());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
  }, [onUnauthorized]);

  // Relue si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    setError(null);
    void load();
  }, [load, language]);

  async function answer(action: Action, proposals: readonly MetadataProposal[]) {
    setBusy(true);
    setError(null);
    try {
      await api.answerMetadataProposals(
        action,
        proposals.map(({ id }) => id),
      );
      notify('info', t(action === 'accept' ? 'corrections.accepted' : 'corrections.ignored'));
      focusById('corrections-title');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
    // Même après un refus : la liste affichée n'est peut-être plus à jour.
    await load();
  }

  function follow(event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <div className="narrow-screen">
      <h1 id="corrections-title" tabIndex={-1}>
        {t('corrections.title')}
      </h1>
      <p className="muted">{t('corrections.intro')}</p>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {groups === null ? (
        error ? (
          <button type="button" className="btn retry-btn" onClick={() => void load()}>
            {t('common.retry')}
          </button>
        ) : (
          <p className="muted">{t('corrections.loading')}</p>
        )
      ) : groups.length === 0 ? (
        <div className="card empty-state">
          <p>{t('corrections.empty')}</p>
        </div>
      ) : (
        groups.map(({ book, device, received_at, proposals }) => (
          <section key={`${book.id} ${proposals.map(({ id }) => id).join(' ')}`} className="card corrections-book" aria-label={book.title}>
            <h2>
              <a href={bookPath(book.id)} onClick={(event) => follow(event, bookPath(book.id))}>
                {book.title}
              </a>
            </h2>
            <p className="muted">
              {t('corrections.changedOn')} <bdi>{device ?? t('corrections.unknownDevice')}</bdi> · {formatMoment(received_at)}
            </p>
            {!book.can_edit && <p className="muted">{t('corrections.readOnly')}</p>}
            <ul className="corrections-list">
              {proposals.map((proposal) => (
                <Correction key={proposal.id} proposal={proposal} canEdit={book.can_edit} busy={busy} onAnswer={(action) => void answer(action, [proposal])} />
              ))}
            </ul>
            {proposals.length > 1 && (
              <div className="corrections-actions">
                {book.can_edit && (
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void answer('accept', proposals)}>
                    {t('corrections.acceptAll')}
                  </button>
                )}
                <button type="button" className="btn" disabled={busy} onClick={() => void answer('ignore', proposals)}>
                  {t('corrections.ignoreAll')}
                </button>
              </div>
            )}
          </section>
        ))
      )}
    </div>
  );
}

const LONG_TEXT = 220;

function formatValue(field: MetadataProposal['field'], value: NonNullable<MetadataProposal['before']>): string {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'number') return formatNumber(value);
  return field === 'language' ? formatLanguage(value) : value;
}

interface CorrectionProps {
  proposal: MetadataProposal;
  canEdit: boolean;
  busy: boolean;
  onAnswer: (action: Action) => void;
}

function Correction({ proposal, canEdit, busy, onAnswer }: CorrectionProps) {
  const t = useTranslate();
  const [expanded, setExpanded] = useState(false);
  const { field, before, after } = proposal;
  const name = t(`field.${field}`);
  const current = before === null ? null : formatValue(field, before);
  const value = formatValue(field, after);
  const long = Math.max(value.length, current?.length ?? 0) > LONG_TEXT;
  const clamp = long && !expanded ? ' enrich-clamped' : '';
  return (
    <li className="correction">
      <div className="enrich-text">
        <span className="enrich-name">{name}</span>
        <span className={`enrich-current${clamp}`}>{current === null ? t('enrich.currentEmpty') : t('enrich.current', { value: current })}</span>
        <span className={`enrich-value${clamp}`}>{value}</span>
        {long && (
          <button type="button" className="btn-link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {t(expanded ? 'enrich.collapse' : 'enrich.expand')}
          </button>
        )}
      </div>
      <div className="corrections-actions">
        {canEdit && (
          <button type="button" className="btn btn-soft" aria-label={t('corrections.acceptNamed', { field: name })} disabled={busy} onClick={() => onAnswer('accept')}>
            {t('corrections.accept')}
          </button>
        )}
        <button type="button" className="btn" aria-label={t('corrections.ignoreNamed', { field: name })} disabled={busy} onClick={() => onAnswer('ignore')}>
          {t('corrections.ignore')}
        </button>
      </div>
    </li>
  );
}
