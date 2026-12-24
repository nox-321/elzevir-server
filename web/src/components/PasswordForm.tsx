import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, formatError } from '../api';
import { useTranslate } from '../i18n/useTranslate';

const MIN_PASSWORD_LENGTH = 12;

interface PasswordFormProps {
  username: string;
  /** Mot de passe donné par un administrateur, à remplacer avant tout autre usage. */
  temporary?: boolean;
  onChanged?: () => void;
  onUnauthorized: () => void;
}

export function PasswordForm({ username, temporary = false, onChanged, onUnauthorized }: PasswordFormProps) {
  const t = useTranslate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  useEffect(() => setError(null), [t]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setChanged(false);
    if (!current || !next) {
      setError(t(temporary ? 'password.missing' : 'settings.password.missing'));
      return;
    }
    if (next !== confirmation) {
      setError(t('settings.password.mismatch'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.changePassword(current, next);
      setCurrent('');
      setNext('');
      setConfirmation('');
      setChanged(true);
      onChanged?.();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatError(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="stack" onSubmit={handleSubmit} noValidate>
      {/* Identifiant attendu par les gestionnaires de mots de passe. */}
      <input type="text" autoComplete="username" value={username} readOnly hidden />
      <label className="field">
        <span>{t(temporary ? 'password.temporary' : 'settings.password.current')}</span>
        <input
          type="password"
          autoComplete="current-password"
          autoFocus={temporary}
          required
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
          disabled={submitting}
        />
      </label>
      <label className="field">
        <span>{t('settings.password.next', { min: MIN_PASSWORD_LENGTH })}</span>
        <input
          type="password"
          autoComplete="new-password"
          required
          value={next}
          onChange={(event) => setNext(event.target.value)}
          disabled={submitting}
        />
      </label>
      <label className="field">
        <span>{t('settings.password.confirmation')}</span>
        <input
          type="password"
          autoComplete="new-password"
          required
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
          disabled={submitting}
        />
      </label>
      {!temporary && <p className="muted">{t('settings.password.note')}</p>}
      <button type="submit" className="btn btn-primary" disabled={submitting}>
        {t(submitting ? 'common.saving' : 'settings.password.submit')}
      </button>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {changed && (
        <p className="form-success" role="status">
          {t('settings.password.changed')}
        </p>
      )}
    </form>
  );
}
