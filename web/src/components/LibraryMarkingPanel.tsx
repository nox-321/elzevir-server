import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, formatError, type LibraryMarking } from '../api';
import { formatMoment } from '../format';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { ProgressBar } from './ProgressBar';
import { DownloadForm } from './ServerBackupPanel';
import { SettingsRow } from './SettingsRow';

const REFRESH_MS = 2_000;

/** « Marquer la bibliothèque » : écrit l'identifiant de chaque livre dans son fichier. Réservé aux administrateurs. */
export function LibraryMarkingPanel({ onUnauthorized }: { onUnauthorized: () => void }) {
  const t = useTranslate();
  const language = useLanguage();
  const [marking, setMarking] = useState<LibraryMarking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (task: () => Promise<LibraryMarking>) => {
      setBusy(true);
      setError(null);
      try {
        setMarking(await task());
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) onUnauthorized();
        else setError(formatError(err));
      } finally {
        setBusy(false);
      }
    },
    [onUnauthorized],
  );

  // Relu si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    void run(api.getLibraryMarking);
  }, [run, language]);

  const running = marking?.run?.state === 'running';
  useEffect(() => {
    if (!running || busy) return undefined;
    const timer = window.setTimeout(() => void run(api.getLibraryMarking), REFRESH_MS);
    return () => window.clearTimeout(timer);
  }, [marking, running, busy, run]);

  if (!marking) {
    return (
      <div className="backup-message">
        {error ? (
          <>
            <p className="form-error" role="alert">
              {error}
            </p>
            <button type="button" className="btn" onClick={() => void run(api.getLibraryMarking)}>
              {t('common.retry')}
            </button>
          </>
        ) : (
          <p className="muted">{t('marking.loading')}</p>
        )}
      </div>
    );
  }

  const { run: last, total, marked, unmodifiable, failed, issues } = marking;
  const left = total - marked - unmodifiable - failed;
  /** Ce qui ne se modifie pas ne se modifiera pas mieux la fois suivante. */
  const canStart = !running && left + failed > 0;
  const resumable = last !== null && ['stopped', 'interrupted', 'space', 'error'].includes(last.state);
  const hint = running ? t('marking.progress', { marked, total }) : marked === total ? t('marking.allMarked') : t('marking.hint', { marked, total });
  return (
    <SettingsRow title={t('marking.title')} hint={hint}>
      <p className="muted">{t('marking.intro')}</p>
      {canStart && (
        <>
          <h4 className="settings-guide-title">{t('marking.backupTitle')}</h4>
          <p className="settings-warning">{t('marking.backup')}</p>
          <DownloadForm download={{ books: true }} onStarted={() => undefined} onUnauthorized={onUnauthorized} />
          <h4 className="settings-guide-title">{t('marking.startTitle')}</h4>
        </>
      )}

      <div className="marking-progress">
        <ProgressBar fraction={total === 0 ? 1 : marked / total} />
        <dl className="marking-counts">
          {(
            [
              ['marked', marked],
              ['left', left],
              ['unmodifiable', unmodifiable],
              ['failed', failed],
            ] as const
          ).map(([name, value]) => (
            <div key={name}>
              <dt>{t(`marking.${name}`)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {last && (
        <p className="muted" role="status">
          {last.state === 'running' ? t(marking.waiting ? 'marking.waiting' : 'marking.running') : t(`marking.state.${last.state}`, { moment: formatMoment(last.finished_at ?? last.started_at) })}
        </p>
      )}

      {running ? (
        <button type="button" className="btn" disabled={busy} onClick={() => void run(api.stopLibraryMarking)}>
          {t('marking.stop')}
        </button>
      ) : (
        canStart && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(api.startLibraryMarking)}>
            {t(resumable ? 'marking.resume' : last ? 'marking.retry' : 'marking.start')}
          </button>
        )
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {issues.length > 0 && (
        <>
          <h4 className="settings-guide-title">{t('marking.issues')}</h4>
          <ul className="marking-issues">
            {issues.map(({ id, title, reason }) => (
              <li key={id}>
                <span>{title}</span>
                <span className="muted">{t(`marking.reason.${reason}`)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {!running && unmodifiable + failed > issues.length && (
        <p className="muted">{t('marking.otherIssues', { count: unmodifiable + failed - issues.length })}</p>
      )}
    </SettingsRow>
  );
}
