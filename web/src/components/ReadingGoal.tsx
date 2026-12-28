import { useId, useState, type FormEvent } from 'react';
import { ApiError, api, formatError } from '../api';
import { focusById } from '../focus';
import { formatNumber } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { ProgressBar } from './ProgressBar';

const MAX_GOAL = 10_000;

interface ReadingGoalProps {
  year: number;
  goal: number | null;
  finished: number;
  onChange: (goal: number | null) => void;
  onUnauthorized: () => void;
}

/** Objectif de livres de l'année et ce qu'il en reste. */
export function ReadingGoal({ year, goal, finished, onChange, onUnauthorized }: ReadingGoalProps) {
  const t = useTranslate();
  const id = useId();
  const editId = `${id}-edit`;
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setDraft(null);
    setError(null);
    focusById(editId);
  }

  async function save(books: number | null) {
    setBusy(true);
    setError(null);
    try {
      await api.setReadingGoal(year, books);
      onChange(books);
      close();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const books = Number(draft);
    if (Number.isInteger(books) && books >= 1 && books <= MAX_GOAL) void save(books);
    else setError(t('goal.invalid', { max: formatNumber(MAX_GOAL) }));
  }

  const left = goal === null ? 0 : goal - finished;
  return (
    <section className="card stats-card">
      <h2>{t('goal.title', { year })}</h2>
      {goal !== null && (
        <>
          <p className="goal-figure">
            <strong>{formatNumber(finished)}</strong> {t('goal.outOf', { count: goal })}
          </p>
          <ProgressBar fraction={Math.min(1, finished / goal)} />
          <p className="muted">{left > 0 ? t('goal.left', { count: left }) : t('goal.reached')}</p>
        </>
      )}
      {draft === null ? (
        <button
          type="button"
          id={editId}
          className="btn goal-edit"
          onClick={() => {
            setDraft(goal === null ? '' : String(goal));
            focusById(`${id}-books`);
          }}
        >
          {t(goal === null ? 'goal.set' : 'goal.change')}
        </button>
      ) : (
        <form className="field" onSubmit={handleSubmit} noValidate>
          <label htmlFor={`${id}-books`}>{t('goal.books')}</label>
          <div className="corrections-actions">
            <input
              id={`${id}-books`}
              className="goal-input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={5}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {t('common.save')}
            </button>
            {goal !== null && (
              <button type="button" className="btn" disabled={busy} onClick={() => void save(null)}>
                {t('goal.remove')}
              </button>
            )}
            <button type="button" className="btn" disabled={busy} onClick={close}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
