import { useEffect, useId, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { ApiError, api, formatError, type AccountSettings, type ServerModule, type UserSession } from '../api';
import { AccountSelect } from '../components/AccountSelect';
import { AccountsPanel } from '../components/AccountsPanel';
import { ApplicationRow } from '../components/ApplicationRow';
import { CopyField } from '../components/CopyField';
import { DateTimePickers } from '../components/DateTimePickers';
import { DevicesPanel } from '../components/DevicesPanel';
import { FontsPanel } from '../components/FontsPanel';
import { LogOutIcon, SunIcon, TrashIcon } from '../components/Icons';
import { LanguagePicker } from '../components/LanguagePicker';
import { ModulesPanel } from '../components/ModulesPanel';
import type { Notify } from '../components/Notice';
import { OfflineRow } from '../components/OfflineRow';
import { PairingPanel } from '../components/PairingPanel';
import { PasswordForm } from '../components/PasswordForm';
import { CountLink } from '../components/CountLink';
import { LibraryMarkingPanel } from '../components/LibraryMarkingPanel';
import { ServerBackupPanel } from '../components/ServerBackupPanel';
import { SettingsRow } from '../components/SettingsRow';
import { TokensPanel } from '../components/TokensPanel';
import { RichText } from '../i18n/RichText';
import { useTranslate } from '../i18n/useTranslate';
import { getThemeChoice, setThemeChoice, subscribeToThemeChoice, THEME_CHOICES } from '../theme';

interface SettingsScreenProps {
  user: UserSession;
  /** Arrivée par « Associer une liseuse ». */
  showPairing: boolean;
  onSettingsChange: (change: Partial<AccountSettings>) => void;
  onModules: (modules: ServerModule[]) => void;
  notify: Notify;
  loggingOut: boolean;
  onLogout: () => void;
  onNavigate: (path: string) => void;
  onUnauthorized: () => void;
}

/** Ce que le site reporte sur les liseuses : réglage, et textes. */
const TO_DEVICE = [
  ['shelves_to_device', 'shelves'],
  ['marks_to_device', 'marks'],
  ['highlights_to_device', 'highlights'],
] as const;

const GUIDE_STEPS = ['key', 'menu', 'server', 'login', 'matching', 'auto'] as const;

export function SettingsScreen({
  user,
  showPairing,
  onSettingsChange,
  onModules,
  notify,
  loggingOut,
  onLogout,
  onNavigate,
  onUnauthorized,
}: SettingsScreenProps) {
  const t = useTranslate();
  const { username } = user;
  /** Change quand une liseuse est renommée ou oubliée. */
  const [devicesVersion, setDevicesVersion] = useState(0);
  return (
    <div className="settings">
      <h1>{t('settings.title')}</h1>

      <SettingsSection title={t('settings.appearance')}>
        <ThemePicker />
        <LanguagePicker settings={user} onChange={onSettingsChange} onUnauthorized={onUnauthorized} />
        <DateTimePickers settings={user} onChange={onSettingsChange} onUnauthorized={onUnauthorized} />
      </SettingsSection>

      <SettingsSection title={t('settings.device')}>
        <SettingsRow title={t('pairing.title')} hint={t('pairing.hint')} startOpen={showPairing}>
          <PairingPanel version={devicesVersion} onUnauthorized={onUnauthorized} />
        </SettingsRow>

        <SettingsRow title={t('settings.opds.title')} hint={t('settings.opds.hint')}>
          <CopyField label={t('settings.opds.url')} value={`${window.location.origin}/opds/recent`} />
          <CopyField label={t('settings.opds.username')} value={username} />
          <p className="muted">{t('settings.opds.password')}</p>
        </SettingsRow>

        <SettingsRow title={t('settings.sync.title')} hint={t('settings.sync.hint')}>
          <p className="muted">{t('settings.sync.intro')}</p>
          <CopyField label={t('settings.sync.server')} value={window.location.origin} />
          <CopyField label={t('settings.sync.username')} value={username} />
          <SyncKeyForm onUnauthorized={onUnauthorized} />

          <h4 className="settings-guide-title">{t('settings.guide.title')}</h4>
          <p className="muted">
            <RichText text={t('settings.guide.plugin')} />
          </p>
          <ol className="settings-steps">
            {GUIDE_STEPS.map((step) => (
              <li key={step}>
                <RichText text={t(`settings.guide.${step}`)} />
              </li>
            ))}
          </ol>
        </SettingsRow>

        <SettingsRow title={t('fonts.title')} hint={t('fonts.hint')}>
          <FontsPanel onUnauthorized={onUnauthorized} />
        </SettingsRow>

        <AccountSelect
          setting="auto_next_volume"
          value={user.auto_next_volume}
          title={t('settings.nextVolume.title')}
          hint={t('settings.nextVolume.hint')}
          options={[
            { value: false, label: t('settings.nextVolume.off') },
            { value: true, label: t('settings.nextVolume.on') },
          ]}
          onChange={onSettingsChange}
          onUnauthorized={onUnauthorized}
        />
      </SettingsSection>

      <SettingsSection id="settings-devices" title={t('settings.devices')}>
        {TO_DEVICE.map(([setting, key]) => (
          <AccountSelect
            key={setting}
            setting={setting}
            value={user[setting]}
            title={t(`settings.${key}.title`)}
            hint={t(`settings.${key}.hint`)}
            options={[
              { value: true, label: t('settings.nextVolume.on') },
              { value: false, label: t('settings.nextVolume.off') },
            ]}
            onChange={onSettingsChange}
            onUnauthorized={onUnauthorized}
          />
        ))}
        <CountLink to="corrections" place="settings" onNavigate={onNavigate} />
        <DevicesPanel notify={notify} onChanged={() => setDevicesVersion((version) => version + 1)} onUnauthorized={onUnauthorized} />
      </SettingsSection>

      <SettingsSection title={t('settings.sending')}>
        <SettingsRow title={t('tokens.title')} hint={t('tokens.hint')}>
          <TokensPanel onUnauthorized={onUnauthorized} />
        </SettingsRow>
      </SettingsSection>

      {user.role === 'admin' && (
        <>
          <SettingsSection title={t('settings.accounts')}>
            <AccountsPanel ownId={user.id} notify={notify} onUnauthorized={onUnauthorized} />
          </SettingsSection>
          <SettingsSection title={t('settings.modules')}>
            <ModulesPanel onModules={onModules} notify={notify} onUnauthorized={onUnauthorized} />
          </SettingsSection>
          <SettingsSection title={t('settings.serverBackup')}>
            <ServerBackupPanel onUnauthorized={onUnauthorized} />
          </SettingsSection>
        </>
      )}

      <SettingsSection title={t('settings.library')}>
        <CountLink to="duplicates" place="settings" onNavigate={onNavigate} />
        <ApplicationRow onNavigate={onNavigate} />
        <OfflineRow onNavigate={onNavigate} />
        {user.role === 'admin' && (
          <>
            <LibraryMarkingPanel onUnauthorized={onUnauthorized} />
            <AccountSelect
              setting="show_guide"
              value={user.show_guide}
              title={t('settings.guide.show')}
              hint={t('settings.guide.showHint')}
              options={[
                { value: true, label: t('settings.guide.shown') },
                { value: false, label: t('settings.guide.hidden') },
              ]}
              onChange={onSettingsChange}
              onUnauthorized={onUnauthorized}
            />
          </>
        )}
      </SettingsSection>

      <SettingsSection title={t('settings.account')}>
        {/* Sur petit écran, la barre de navigation n'a pas la place de la corbeille. */}
        <div className="settings-row settings-trash">
          <button type="button" className="settings-row-btn" onClick={() => onNavigate('/trash')}>
            <span className="settings-row-text">
              <span className="settings-row-title">{t('nav.trash')}</span>
            </span>
            <TrashIcon />
          </button>
        </div>
        <SettingsRow title={t('settings.password.title')} hint={t('settings.password.hint')}>
          <PasswordForm username={username} onUnauthorized={onUnauthorized} />
        </SettingsRow>
        <div className="settings-row">
          <button type="button" className="settings-row-btn" disabled={loggingOut} onClick={onLogout}>
            <span className="settings-row-text">
              <span className="settings-row-title">{t(loggingOut ? 'settings.loggingOut' : 'settings.logout')}</span>
              <span className="settings-row-hint">{t('settings.loggedInAs', { username })}</span>
            </span>
            <LogOutIcon />
          </button>
        </div>
      </SettingsSection>

      {user.server_version && <p className="muted settings-version">{t('settings.version', { version: user.server_version })}</p>}
    </div>
  );
}

/** `id` : titre auquel donner le focus quand la ligne utilisée disparaît. */
function SettingsSection({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  const generatedId = useId();
  const headingId = id ?? generatedId;
  return (
    <section className="settings-section" aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={id ? -1 : undefined}>{title}</h2>
      <div className="settings-card">{children}</div>
    </section>
  );
}

function ThemePicker() {
  const t = useTranslate();
  const choice = useSyncExternalStore(subscribeToThemeChoice, getThemeChoice);
  const labelId = useId();
  return (
    <div className="theme-picker">
      <h3 id={labelId} className="settings-row-title">
        {t('theme.title')}
      </h3>
      <div className="segmented" role="group" aria-labelledby={labelId}>
        {THEME_CHOICES.map((value) => (
          <button
            key={value}
            type="button"
            className="segmented-btn"
            aria-pressed={choice === value}
            onClick={() => setThemeChoice(value)}
          >
            {value === 'light' && <SunIcon className="segmented-icon" />}
            {t(`theme.${value}`)}
          </button>
        ))}
      </div>
      <p className="settings-row-hint">{t('theme.hint')}</p>
    </div>
  );
}

function SyncKeyForm({ onUnauthorized }: Pick<SettingsScreenProps, 'onUnauthorized'>) {
  const t = useTranslate();
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncKey, setSyncKey] = useState<string | null>(null);
  // Une erreur est écrite dans la langue du moment : elle ne survit pas à un changement de langue.
  useEffect(() => setError(null), [t]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password) {
      setError(t('settings.sync.passwordMissing'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const generated = await api.generateSyncKey(password);
      setSyncKey(generated.sync_key);
      setPassword('');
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
    <>
      {syncKey && (
        <div className="stack settings-key" role="status">
          <CopyField label={t('settings.sync.key')} value={syncKey} />
          <p className="muted">{t('settings.sync.keyOnce')}</p>
        </div>
      )}

      <form className="stack" onSubmit={handleSubmit} noValidate>
        <label className="field">
          <span>{t('settings.sync.password')}</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={submitting}
          />
        </label>
        <p className="settings-warning">{t('settings.sync.warning')}</p>
        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {t(submitting ? 'settings.sync.generating' : 'settings.sync.generate')}
        </button>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </>
  );
}
