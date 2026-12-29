import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, formatError, type BulkEdit } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { ProgressBar } from './ProgressBar';

const REFRESH_MS = 1_500;

interface BulkEditStatusProps {
  /** Change quand une correction vient d'être lancée. */
  version: number;
  /** Des livres ont changé. */
  onProgress: () => void;
  onUnauthorized: () => void;
}

/** Avancement de la dernière correction de plusieurs livres, tant qu'elle n'est pas finie sans accroc ou que l'on n'a pas vu son bilan. */
export function BulkEditStatus({ version, onProgress, onUnauthorized }: BulkEditStatusProps) {
  const t = useTranslate();
  const [edit, setEdit] = useState<BulkEdit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const seenRef = useRef<{ processed: number; state: string } | null>(null);

  const run = useCallback(
    async (task: () => Promise<{ edit: BulkEdit | null } | void>) => {
      setBusy(true);
      setError(null);
      try {
        const next = (await task())?.edit ?? null;
        const seen = seenRef.current;
        seenRef.current = next && { processed: next.processed, state: next.state };
        if (next && seen && (seen.processed !== next.processed || seen.state !== next.state) && next.state !== 'running') onProgressRef.current();
        setEdit(next);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) onUnauthorized();
        else setError(formatError(err));
      } finally {
        setBusy(false);
      }
    },
    [onUnauthorized],
  );

  useEffect(() => {
    void run(api.getBulkEdit);
  }, [run, version]);

  const running = edit?.state === 'running';
  useEffect(() => {
    if (!running || busy) return undefined;
    const timer = window.setTimeout(() => void run(api.getBulkEdit), REFRESH_MS);
    return () => window.clearTimeout(timer);
  }, [edit, running, busy, run]);

  if (!edit) return null;
  const { state, total, processed, issues, waiting } = edit;
  const finished = state === 'done';
  const retryable = finished && issues.some(({ reason }) => reason === 'missing' || reason === 'error');
  return (
    <section className="card bulk-edit-status" aria-label={t('bulkEdit.status')}>
      <p role="status">
        {state === 'running'
          ? t(waiting ? 'bulkEdit.waiting' : 'bulkEdit.running', { done: processed, total })
          : state === 'done'
            ? t('bulkEdit.state.done', { count: total - issues.length })
            : t(`bulkEdit.state.${state}`, { done: processed, total })}
      </p>
      {!finished && <ProgressBar fraction={total === 0 ? 1 : processed / total} />}
      {issues.length > 0 && !running && (
        <ul className="marking-issues">
          {issues.map(({ id, title, reason }) => (
            <li key={id}>
              <span>{title}</span>
              <span className="muted">{t(`bulkEdit.reason.${reason}`)}</span>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="bulk-edit-actions">
        {running ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void run(api.stopBulkEdit)}>
            {t('marking.stop')}
          </button>
        ) : (
          <>
            {(!finished || retryable) && (
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run(api.resumeBulkEdit)}>
                {t(finished ? 'common.retry' : 'marking.resume')}
              </button>
            )}
            <button type="button" className="btn" disabled={busy} onClick={() => void run(api.forgetBulkEdit)}>
              {t(finished ? 'common.close' : 'bulkEdit.forget')}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
