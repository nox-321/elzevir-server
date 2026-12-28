import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, api, formatError, type BackupSchedule, type ServerBackupOverview, type ServerBackupSettings } from '../api';
import { focusById } from '../focus';
import { capitalize, formatFileSize, formatMoment } from '../format';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { ConfirmActions } from './ConfirmActions';
import { SettingsRow } from './SettingsRow';

const SCHEDULES: readonly BackupSchedule[] = ['off', 'daily', 'weekly'];
const KEEP_CHOICES = [1, 2, 3, 5, 7, 14, 30];
/** Tant qu'une sauvegarde est en cours, la page se met à jour seule. */
const REFRESH_MS = 3_000;

/** Sauvegarde du serveur entier, réservée aux administrateurs. */
export function ServerBackupPanel({ onUnauthorized }: { onUnauthorized: () => void }) {
  const t = useTranslate();
  const language = useLanguage();
  const [overview, setOverview] = useState<ServerBackupOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setOverview(await api.getServerBackups());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
  }, [onUnauthorized]);

  // Relue si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    void load();
  }, [load, language]);

  useEffect(() => {
    if (!overview?.running) return undefined;
    const timer = window.setTimeout(() => void load(), REFRESH_MS);
    return () => window.clearTimeout(timer);
  }, [overview, load]);

  if (!overview) {
    return (
      <div className="backup-message">
        {error ? (
          <>
            <p className="form-error" role="alert">
              {error}
            </p>
            <button type="button" className="btn" onClick={() => void load()}>
              {t('common.retry')}
            </button>
          </>
        ) : (
          <p className="muted">{t('devices.loading')}</p>
        )}
      </div>
    );
  }
  const { settings, failure } = overview;
  const hint = failure
    ? t('serverBackup.autoFailed')
    : settings.schedule === 'off'
      ? t('serverBackup.schedule.off')
      : overview.last_success_at === null
        ? t(`serverBackup.schedule.${settings.schedule}`)
        : t('serverBackup.autoLast', { schedule: t(`serverBackup.schedule.${settings.schedule}`), moment: formatMoment(overview.last_success_at) });
  return (
    <>
      <SettingsRow title={t('serverBackup.download')} hint={t('serverBackup.downloadHint')}>
        <NewBackupForm overview={overview} onStarted={load} onUnauthorized={onUnauthorized} />
      </SettingsRow>
      <SettingsRow title={t('serverBackup.auto')} hint={hint}>
        <AutomaticBackups overview={overview} onChanged={load} onUnauthorized={onUnauthorized} />
      </SettingsRow>
    </>
  );
}

interface FormProps {
  overview: ServerBackupOverview;
  onUnauthorized: () => void;
}

function NewBackupForm({ overview, onStarted, onUnauthorized }: FormProps & { onStarted: () => Promise<void> }) {
  const t = useTranslate();
  const [books, setBooks] = useState(true);
  return (
    <>
      <p className="muted">{t('serverBackup.intro')}</p>
      <p className="settings-warning">{t('serverBackup.secrets')}</p>
      <BooksChoice books={books} overview={overview} onChange={setBooks} />
      <DownloadForm
        download={{ books }}
        onStarted={() => window.setTimeout(() => void onStarted(), 1_000)}
        onUnauthorized={onUnauthorized}
      />
      {overview.running && (
        <p className="muted" role="status">
          {t('serverBackup.running')}
        </p>
      )}
      <p className="settings-row-hint">{t('serverBackup.restore')}</p>
    </>
  );
}

function BooksChoice({ books, overview, disabled, onChange }: { books: boolean; overview: ServerBackupOverview; disabled?: boolean; onChange: (books: boolean) => void }) {
  const t = useTranslate();
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{t('serverBackup.content')}</label>
      <select id={id} value={String(books)} disabled={disabled} onChange={(event) => onChange(event.target.value === 'true')}>
        <option value="true">{t('serverBackup.full', { size: formatFileSize(overview.size.full) })}</option>
        <option value="false">{t('serverBackup.withoutBooks', { size: formatFileSize(overview.size.without_books) })}</option>
      </select>
      {!books && <p className="settings-row-hint">{t('serverBackup.withoutBooksNote')}</p>}
    </div>
  );
}

interface DownloadFormProps {
  download: { books: boolean } | { name: string };
  onStarted: () => void;
  onUnauthorized: () => void;
}

/** Le mot de passe est échangé contre une adresse à usage unique, que le navigateur enregistre au fil de l'eau. */
export function DownloadForm({ download, onStarted, onUnauthorized }: DownloadFormProps) {
  const t = useTranslate();
  const id = useId();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password) {
      setError(t('modules.passwordMissing'));
      return;
    }
    setBusy(true);
    setError(null);
    setStarted(false);
    try {
      const { url } = await api.prepareServerBackup(password, download);
      setPassword('');
      setStarted(true);
      const link = document.createElement('a');
      link.href = url;
      link.download = '';
      link.click();
      onStarted();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <div className="field">
        <label htmlFor={id}>{t('serverBackup.password')}</label>
        <input id={id} type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} />
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {t('serverBackup.start')}
      </button>
      {started && <p role="status">{t('serverBackup.started')}</p>}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function AutomaticBackups({ overview, onChanged, onUnauthorized }: FormProps & { onChanged: () => Promise<void> }) {
  const t = useTranslate();
  const listId = useId();
  const scheduleId = useId();
  const keepId = useId();
  const { settings, failure, folder, copies } = overview;
  const [open, setOpen] = useState<{ name: string; action: 'download' | 'delete' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(task: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await task();
      await onChanged();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const save = (change: Partial<ServerBackupSettings>) => void run(() => api.configureServerBackups({ ...settings, ...change }));

  async function remove(name: string) {
    const removed = await run(async () => {
      try {
        await api.deleteServerBackup(name);
      } catch (err) {
        // Déjà supprimée, à la main ou par la rotation : le résultat voulu est atteint.
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
    });
    if (!removed) return;
    setOpen(null);
    focusById(listId);
  }

  return (
    <>
      <div className="field">
        <label htmlFor={scheduleId}>{t('serverBackup.frequency')}</label>
        <select id={scheduleId} value={settings.schedule} disabled={busy} onChange={(event) => save({ schedule: event.target.value as BackupSchedule })}>
          {SCHEDULES.map((schedule) => (
            <option key={schedule} value={schedule}>
              {t(`serverBackup.schedule.${schedule}`)}
            </option>
          ))}
        </select>
      </div>
      {settings.schedule !== 'off' && (
        <>
          <div className="field">
            <label htmlFor={keepId}>{t('serverBackup.keep')}</label>
            <select id={keepId} value={settings.keep} disabled={busy} onChange={(event) => save({ keep: Number(event.target.value) })}>
              {[...new Set([...KEEP_CHOICES, settings.keep])]
                .sort((a, b) => a - b)
                .map((keep) => (
                  <option key={keep} value={keep}>
                    {keep}
                  </option>
                ))}
            </select>
          </div>
          <BooksChoice books={settings.books} overview={overview} disabled={busy} onChange={(books) => save({ books })} />
        </>
      )}
      <p className="settings-row-hint">
        {t('serverBackup.folder', { free: formatFileSize(folder.free) })} <code>{folder.path}</code>
      </p>
      {folder.same_volume && <p className="settings-warning">{t('serverBackup.sameVolume')}</p>}
      {failure && (
        <p className="form-error" role="alert">
          {t(`serverBackup.failure.${failure.code}`, { moment: formatMoment(failure.at) })}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <h4 className="settings-guide-title">{t('serverBackup.copies')}</h4>
      <div id={listId} tabIndex={-1}>
        {overview.running && (
          <p className="muted" role="status">
            {t('serverBackup.running')}
          </p>
        )}
        {copies.length === 0 && <p className="muted">{t('serverBackup.none')}</p>}
        <ul className="token-list">
          {copies.map((copy) => {
            const moment = formatMoment(copy.created_at);
            return (
              <li key={copy.name}>
                <span className="settings-row-text">
                  <span className="settings-row-title">{capitalize(moment)}</span>
                  <span className="settings-row-hint">
                    {t(copy.books ? 'serverBackup.full' : 'serverBackup.withoutBooks', { size: formatFileSize(copy.size) })}
                  </span>
                </span>
                {open?.name === copy.name && open.action === 'delete' ? (
                  <ConfirmActions
                    question={t('serverBackup.deleteQuestion', { moment })}
                    confirmLabel={t('common.delete')}
                    busyLabel={t('common.deleting')}
                    busy={busy}
                    onCancel={() => {
                      setOpen(null);
                      focusById(`${listId}-${copy.name}`);
                    }}
                    onConfirm={() => void remove(copy.name)}
                  />
                ) : (
                  <span className="pairing-actions">
                    <button
                      type="button"
                      className="btn"
                      aria-expanded={open?.name === copy.name}
                      aria-label={t('serverBackup.downloadNamed', { moment })}
                      onClick={() => setOpen(open?.name === copy.name ? null : { name: copy.name, action: 'download' })}
                    >
                      {t('backups.download')}
                    </button>
                    <button
                      type="button"
                      id={`${listId}-${copy.name}`}
                      className="btn btn-danger"
                      aria-label={t('serverBackup.deleteNamed', { moment })}
                      onClick={() => setOpen({ name: copy.name, action: 'delete' })}
                    >
                      {t('common.delete')}
                    </button>
                  </span>
                )}
                {open?.name === copy.name && open.action === 'download' && (
                  <DownloadForm download={{ name: copy.name }} onStarted={() => undefined} onUnauthorized={onUnauthorized} />
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}
