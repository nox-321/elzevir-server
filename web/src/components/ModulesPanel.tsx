import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, api, formatError, type Account, type ModuleChange, type ModuleLogEntry, type ServerModule } from '../api';
import { focusById } from '../focus';
import { formatElapsed, formatMoment } from '../format';
import { RichText } from '../i18n/RichText';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { ConfirmActions } from './ConfirmActions';
import { ModulePanel } from './ModulePanelFrame';
import type { Notify } from './Notice';
import { SettingsRow } from './SettingsRow';

/** Limite du serveur. */
const MENU_LABEL_MAX = 12;

interface ModulesPanelProps {
  /** Modules relus, dont dépend le menu. */
  onModules: (modules: ServerModule[]) => void;
  notify: Notify;
  onUnauthorized: () => void;
}

interface ModulesData {
  enabled: boolean;
  modules: ServerModule[];
  accounts: Account[];
}

/** Modules du serveur, réservés aux administrateurs. `<bdi>` : ces textes viennent des modules. */
export function ModulesPanel({ onModules, notify, onUnauthorized }: ModulesPanelProps) {
  const t = useTranslate();
  const language = useLanguage();
  const panelId = useId();
  const [data, setData] = useState<ModulesData | null>(null);
  const [error, setError] = useState<string | null>(null);

  // La liste affichée reste en place pendant une relecture : une saisie y est peut-être en cours.
  const load = useCallback(async () => {
    setError(null);
    try {
      const { enabled, modules } = await api.listModules();
      onModules(modules);
      setData({ enabled, modules, accounts: enabled ? await api.listAccounts() : [] });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
  }, [onModules, onUnauthorized]);

  useEffect(() => {
    void load();
  }, [load, language]);

  if (data && !data.enabled) {
    return (
      <p className="backup-message muted">
        <span>
          <RichText text={t('modules.off')} />
        </span>
      </p>
    );
  }

  function summarize(module: ServerModule): string {
    const summary = t('modules.summary', { state: t(`modules.state.${module.state}`), version: module.version });
    const { last_run: lastRun } = module;
    if (!lastRun) return summary;
    return t(lastRun.ok ? 'modules.lastRun' : 'modules.lastRunFailed', { summary, elapsed: formatElapsed(lastRun.at) });
  }

  return (
    <div id={panelId} tabIndex={-1}>
      {error && (
        <div className="backup-message">
          <p className="form-error" role="alert">
            {error}
          </p>
          <button type="button" className="btn" onClick={() => void load()}>
            {t('common.retry')}
          </button>
        </div>
      )}
      {!data && !error && <p className="backup-message muted">{t('modules.loading')}</p>}
      {data?.modules.map((module) => (
        <div key={module.id} className="module-item">
          <SettingsRow title={<bdi>{module.name}</bdi>} hint={summarize(module)}>
            <ModuleForm
              // Une mise à jour peut changer les réglages : la saisie repart de zéro.
              key={`${module.version} ${module.installed_at}`}
              module={module}
              accounts={data.accounts}
              onChanged={load}
              onUnauthorized={onUnauthorized}
            />
            <ModuleLog id={module.id} onOpen={load} onUnauthorized={onUnauthorized} />
            <Uninstall
              module={module}
              onUninstalled={async () => {
                notify('info', t('modules.uninstalled', { name: module.name }));
                await load();
                focusById(panelId);
              }}
              onUnauthorized={onUnauthorized}
            />
          </SettingsRow>
          {/* La bibliothèque est relue à chaque ouverture ; ici, seul l'état des modules peut être périmé. */}
          <ModulePanel key={`panel ${module.version} ${module.installed_at}`} module={module} onReload={load} />
        </div>
      ))}
      {data && (
        <SettingsRow title={t('modules.install')} hint={t('modules.installHint')}>
          <InstallForm notify={notify} onInstalled={load} onUnauthorized={onUnauthorized} />
        </SettingsRow>
      )}
    </div>
  );
}

/** Exécute une demande, avec son erreur et son attente. Une session expirée renvoie à la connexion. */
function useRequest(onUnauthorized: () => void) {
  const t = useTranslate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Une erreur est écrite dans la langue du moment : elle ne survit pas à un changement de langue.
  useEffect(() => setError(null), [t]);

  async function run(task: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await task();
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
  return { busy, error, setError, run };
}

function RequestError({ error }: { error: string | null }) {
  return error ? (
    <p className="form-error" role="alert">
      {error}
    </p>
  ) : null;
}

interface ModuleFormProps {
  module: ServerModule;
  accounts: Account[];
  onChanged: () => Promise<void>;
  onUnauthorized: () => void;
}

function ModuleForm({ module, accounts, onChanged, onUnauthorized }: ModuleFormProps) {
  const t = useTranslate();
  const { busy, error, run } = useRequest(onUnauthorized);
  const [recipient, setRecipient] = useState(module.user_id);
  /** Saisie en cours ; un secret n'y est que s'il est remplacé, ou effacé par un texte vide. */
  const [values, setValues] = useState<Record<string, string>>({});
  const [menu, setMenu] = useState(module.menu);
  const [saved, setSaved] = useState(false);
  const enabled = module.state !== 'disabled';
  const { problem } = module;

  function edit(key: string, value: string) {
    setSaved(false);
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function editMenu(change: Partial<ServerModule['menu']>) {
    setSaved(false);
    setMenu((prev) => ({ ...prev, ...change }));
  }

  /** Champ de secret vidé à la main : la valeur enregistrée est gardée. Seul le bouton l'efface. */
  function editSecret(key: string, value: string) {
    if (value !== '') edit(key, value);
    else setValues(({ [key]: _dropped, ...others }) => others);
  }

  function submit(change: Pick<ModuleChange, 'enabled'>) {
    void run(async () => {
      setSaved(false);
      await api.updateModule(module.id, {
        ...change,
        ...(recipient !== null ? { user_id: recipient } : {}),
        ...(Object.keys(values).length > 0 ? { settings: values } : {}),
        ...(module.ui ? { menu } : {}),
      });
      setValues({});
      setSaved(true);
      await onChanged();
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit({});
  }

  return (
    <form className="stack" onSubmit={handleSubmit} noValidate>
      {problem && (
        <div className="module-problem">
          <p>{t(`modules.problem.${problem.code}`)}</p>
          {problem.detail && (
            <p className="module-detail">
              <bdi>{problem.detail}</bdi>
            </p>
          )}
        </div>
      )}
      <label className="field">
        <span>{t('modules.recipient')}</span>
        <select
          value={recipient ?? ''}
          disabled={busy}
          onChange={(event) => {
            setSaved(false);
            setRecipient(Number(event.target.value));
          }}
        >
          {recipient === null && <option value="">{t('modules.recipientNone')}</option>}
          {accounts.map(({ id, username }) => (
            <option key={id} value={id}>
              {username}
            </option>
          ))}
        </select>
      </label>
      {module.settings.map((setting) => {
        const secret = setting.type === 'secret';
        const erased = secret && values[setting.key] === '';
        return (
          <div key={setting.key} className="stack">
            <label className="field">
              <span>
                <bdi>{setting.label}</bdi>
                {setting.required && ` ${t('modules.required')}`}
              </span>
              <input
                type={secret ? 'password' : 'text'}
                autoComplete={secret ? 'new-password' : 'off'}
                autoCapitalize="none"
                spellCheck={false}
                maxLength={2000}
                required={setting.required}
                placeholder={secret && setting.is_set && !erased ? t('modules.secretSet') : undefined}
                value={values[setting.key] ?? setting.value ?? ''}
                onChange={(event) => (secret ? editSecret : edit)(setting.key, event.target.value)}
                disabled={busy}
              />
            </label>
            {secret && setting.is_set && !setting.required && values[setting.key] === undefined && (
              <button type="button" className="btn module-erase" disabled={busy} onClick={() => edit(setting.key, '')}>
                {t('modules.secretErase')}
              </button>
            )}
            {erased && setting.is_set && <p className="settings-row-hint">{t('modules.secretErased')}</p>}
          </div>
        );
      })}
      {module.ui && (
        <>
          <label className="module-menu-toggle">
            <input type="checkbox" checked={menu.shown} disabled={busy} onChange={(event) => editMenu({ shown: event.target.checked })} />
            {t('modules.menuShown')}
          </label>
          {menu.shown && (
            <label className="field">
              <span>{t('modules.menuLabel', { max: MENU_LABEL_MAX })}</span>
              <input
                type="text"
                autoComplete="off"
                maxLength={MENU_LABEL_MAX}
                placeholder={module.name}
                value={menu.label}
                onChange={(event) => editMenu({ label: event.target.value })}
                disabled={busy}
              />
            </label>
          )}
        </>
      )}
      {enabled ? (
        <>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {t(busy ? 'common.saving' : 'common.save')}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api.updateModule(module.id, { enabled: false });
                await onChanged();
              })
            }
          >
            {t('modules.disable')}
          </button>
        </>
      ) : (
        <>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => submit({ enabled: true })}>
            {t(busy ? 'common.saving' : 'modules.enable')}
          </button>
          <button type="submit" className="btn" disabled={busy}>
            {t('modules.saveOnly')}
          </button>
        </>
      )}
      <p className="settings-row-hint" role="status">
        {saved && !error ? t('modules.saved') : ''}
      </p>
      <RequestError error={error} />
    </form>
  );
}

function ModuleLog({ id, onOpen, onUnauthorized }: { id: string; onOpen: () => Promise<void>; onUnauthorized: () => void }) {
  const t = useTranslate();
  const { busy, error, run } = useRequest(onUnauthorized);
  const [entries, setEntries] = useState<ModuleLogEntry[] | null>(null);

  function read() {
    void run(async () => {
      setEntries(await api.listModuleLog(id));
      await onOpen();
    });
  }

  function describe({ code, message }: ModuleLogEntry): ReactNode {
    if (code === null) return <bdi>{message}</bdi>;
    return (
      <>
        {t(`modules.log.${code}`)}
        {message && (
          <>
            {' — '}
            <bdi>{message}</bdi>
          </>
        )}
      </>
    );
  }

  return (
    <>
      <h4 className="settings-guide-title">{t('modules.log')}</h4>
      {entries &&
        (entries.length === 0 ? (
          <p className="muted">{t('modules.logEmpty')}</p>
        ) : (
          <ul className="module-log" tabIndex={0} aria-label={t('modules.log')}>
            {entries.map((entry) => (
              <li key={entry.id}>
                <span className="settings-row-hint">{formatMoment(entry.logged_at)}</span>
                <span>{describe(entry)}</span>
              </li>
            ))}
          </ul>
        ))}
      <button type="button" className="btn" disabled={busy} onClick={read}>
        {t(entries ? 'modules.logRefresh' : 'modules.logShow')}
      </button>
      <RequestError error={error} />
    </>
  );
}

interface UninstallProps {
  module: ServerModule;
  onUninstalled: () => Promise<void>;
  onUnauthorized: () => void;
}

function Uninstall({ module, onUninstalled, onUnauthorized }: UninstallProps) {
  const t = useTranslate();
  const buttonId = useId();
  const { busy, error, run } = useRequest(onUnauthorized);
  const [asked, setAsked] = useState(false);
  return (
    <>
      {asked ? (
        <ConfirmActions
          question={t('modules.uninstallQuestion', { name: module.name })}
          detail={t('modules.uninstallDetail')}
          confirmLabel={t('modules.uninstallConfirm')}
          busyLabel={t('common.deleting')}
          busy={busy}
          onCancel={() => {
            setAsked(false);
            focusById(buttonId);
          }}
          onConfirm={() =>
            void run(async () => {
              await api.uninstallModule(module.id);
              await onUninstalled();
            })
          }
        />
      ) : (
        <button type="button" id={buttonId} className="btn btn-danger" onClick={() => setAsked(true)}>
          {t('modules.uninstall')}
        </button>
      )}
      <RequestError error={error} />
    </>
  );
}

function InstallForm({ notify, onInstalled, onUnauthorized }: { notify: Notify; onInstalled: () => Promise<void>; onUnauthorized: () => void }) {
  const t = useTranslate();
  const fileLabelId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { busy, error, setError, run } = useRequest(onUnauthorized);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !password) {
      setError(t(file ? 'modules.passwordMissing' : 'modules.fileMissing'));
      return;
    }
    void run(async () => {
      const { name, version, previous_version: previous } = await api.installModule(file, password);
      setFile(null);
      setPassword('');
      notify('info', previous === null ? t('modules.installed', { name }) : t('modules.updated', { name, version }));
      await onInstalled();
    });
  }

  return (
    <form className="stack" onSubmit={handleSubmit} noValidate>
      <p className="settings-warning">{t('modules.warning')}</p>
      <p className="muted">{t('modules.updateHint')}</p>
      <div className="field">
        <span id={fileLabelId}>{t('modules.file')}</span>
        <input
          ref={inputRef}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            // Pour pouvoir choisir de nouveau le même fichier, une fois corrigé.
            event.target.value = '';
            setError(null);
          }}
        />
        <button type="button" className="btn module-file" aria-describedby={fileLabelId} disabled={busy} onClick={() => inputRef.current?.click()}>
          {file ? file.name : t('modules.choose')}
        </button>
      </div>
      <label className="field">
        <span>{t('settings.sync.password')}</span>
        <input
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          disabled={busy}
        />
      </label>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {t(busy ? 'modules.installing' : 'modules.installSubmit')}
      </button>
      <RequestError error={error} />
    </form>
  );
}
