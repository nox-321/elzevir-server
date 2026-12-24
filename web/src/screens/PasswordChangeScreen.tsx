import { PasswordForm } from '../components/PasswordForm';
import { useTranslate } from '../i18n/useTranslate';

interface PasswordChangeScreenProps {
  username: string;
  loggingOut: boolean;
  onChanged: () => void;
  onLogout: () => void;
  onUnauthorized: () => void;
}

/** Seul écran d'un compte dont le mot de passe est temporaire : le serveur refuse tout le reste. */
export function PasswordChangeScreen({ username, loggingOut, onChanged, onLogout, onUnauthorized }: PasswordChangeScreenProps) {
  const t = useTranslate();
  return (
    <main className="login-page">
      <section className="login-box" aria-labelledby="password-title">
        <h1 id="password-title">{t('password.title')}</h1>
        <p className="muted">{t('password.intro')}</p>
        <PasswordForm username={username} temporary onChanged={onChanged} onUnauthorized={onUnauthorized} />
        <button type="button" className="btn" disabled={loggingOut} onClick={onLogout}>
          {t(loggingOut ? 'settings.loggingOut' : 'settings.logout')}
        </button>
        <p className="settings-row-hint">{t('settings.loggedInAs', { username })}</p>
      </section>
    </main>
  );
}
