import { useState, type FormEvent } from 'react';
import { api, formatError, type UserSession } from '../api';
import { RichText } from '../i18n/RichText';
import { useTranslate } from '../i18n/useTranslate';
import { endFirstLaunch, isFirstLaunch } from '../install/install';

interface LoginScreenProps {
  onSuccess: (user: UserSession) => void;
}

export function LoginScreen({ onSuccess }: LoginScreenProps) {
  const t = useTranslate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [firstLaunch] = useState(isFirstLaunch);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError(t('login.missing'));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const user = await api.login(trimmedUser, password);
      endFirstLaunch();
      onSuccess(user);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-box" aria-labelledby="login-title">
        <div className="login-heading">
          <img className="login-logo" src="/icon.svg" alt="" width={88} height={88} />
          <h1 id="login-title" className="login-title">
            Elzevir
          </h1>
          <p className="login-subtitle">{t(firstLaunch ? 'login.firstLaunch' : 'login.subtitle')}</p>
        </div>

        <form className="login-form" onSubmit={handleSubmit} noValidate>
          <label className="field">
            <span>{t('login.username')}</span>
            <input
              type="text"
              name="username"
              autoComplete="username"
              autoFocus
              required
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              disabled={submitting}
            />
          </label>

          <label className="field">
            <span>{t('login.password')}</span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={submitting}
            />
          </label>

          <button type="submit" className="btn btn-primary login-submit" disabled={submitting}>
            {t(submitting ? 'login.submitting' : 'login.submit')}
          </button>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </form>

        {firstLaunch && (
          <section className="card install-card login-offline" aria-labelledby="login-offline-title">
            <h2 id="login-offline-title">{t('login.offlineTitle')}</h2>
            <p>
              <RichText text={t('login.offline')} />
            </p>
          </section>
        )}
      </section>
    </main>
  );
}
