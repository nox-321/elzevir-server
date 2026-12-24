import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, api, formatError, type Account, type AccountWithPassword, type BookDisposal, type Role } from '../api';
import { focusById } from '../focus';
import { formatBookCount } from '../format';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { ConfirmActions } from './ConfirmActions';
import { CopyField } from './CopyField';
import type { Notify } from './Notice';
import { SettingsRow } from './SettingsRow';

const ROLES: readonly Role[] = ['member', 'admin'];

interface AccountsPanelProps {
  /** Compte connecté : il se gère dans « Compte », pas ici. */
  ownId: number;
  notify: Notify;
  onUnauthorized: () => void;
}

/** Gestion des comptes, réservée aux administrateurs. */
export function AccountsPanel({ ownId, notify, onUnauthorized }: AccountsPanelProps) {
  const t = useTranslate();
  const language = useLanguage();
  const panelId = useId();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // La liste affichée reste en place pendant une relecture : un mot de passe temporaire y est peut-être lisible.
  const load = useCallback(async () => {
    setError(null);
    try {
      setAccounts(await api.listAccounts());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
  }, [onUnauthorized]);

  // Relue si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    void load();
  }, [load, language]);

  /** La ligne du compte disparaît avec le bouton qui avait le clavier : il repart de la liste. */
  function handleDeleted(username: string) {
    notify('info', t('accounts.deleted', { username }));
    focusById(panelId);
  }

  function summarize(account: Account): string {
    const summary = t('accounts.summary', { role: t(`accounts.role.${account.role}`), books: formatBookCount(account.book_count) });
    if (account.id === ownId) return t('accounts.self', { summary });
    return account.must_change_password ? t('accounts.temporary', { summary }) : summary;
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
      {!accounts && !error && <p className="backup-message muted">{t('accounts.loading')}</p>}
      {accounts?.map((account) =>
        account.id === ownId ? (
          <div key={account.id} className="settings-row account-self">
            <h3 className="settings-row-title">{account.username}</h3>
            <p className="settings-row-hint">{summarize(account)}</p>
          </div>
        ) : (
          <SettingsRow key={account.id} title={<bdi>{account.username}</bdi>} hint={summarize(account)}>
            <AccountActions account={account} onChanged={load} onDeleted={handleDeleted} onUnauthorized={onUnauthorized} />
          </SettingsRow>
        ),
      )}
      {accounts && (
        <SettingsRow title={t('accounts.new')} hint={t('accounts.newHint')}>
          <AccountForm onCreated={load} onUnauthorized={onUnauthorized} />
        </SettingsRow>
      )}
    </div>
  );
}

function TemporaryPassword({ account }: { account: AccountWithPassword }) {
  const t = useTranslate();
  return (
    <div className="stack settings-key account-password" role="status">
      <CopyField label={t('accounts.password', { username: account.username })} value={account.temporary_password} />
      <p className="muted">{t('accounts.passwordOnce')}</p>
    </div>
  );
}

type AccountAction = 'role' | 'reset' | 'delete';

interface AccountActionsProps {
  account: Account;
  /** Relit la liste ; un compte supprimé en disparaît, avec sa ligne. */
  onChanged: () => Promise<void>;
  onDeleted: (username: string) => void;
  onUnauthorized: () => void;
}

function AccountActions({ account, onChanged, onDeleted, onUnauthorized }: AccountActionsProps) {
  const t = useTranslate();
  const buttonId = useId();
  const [asked, setAsked] = useState<AccountAction | null>(null);
  const [books, setBooks] = useState<BookDisposal>('transfer');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reset, setReset] = useState<AccountWithPassword | null>(null);
  useEffect(() => setError(null), [t]);

  const { username } = account;
  const promoting = account.role !== 'admin';
  // Les livres détenus aussi par un autre compte lui restent : il n'y a rien à en décider.
  const hasBooks = account.sole_book_count + account.sole_trash_count > 0;

  function ask(action: AccountAction) {
    setError(null);
    setReset(null);
    setBooks('transfer');
    setAsked(action);
    // Le nombre de livres annoncé avant une suppression doit être à jour.
    if (action === 'delete') void onChanged();
  }

  function close(action: AccountAction) {
    setAsked(null);
    focusById(`${buttonId}-${action}`);
  }

  async function run(action: AccountAction, task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
      await onChanged();
      if (action === 'delete') onDeleted(username);
      else close(action);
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
    <>
      {asked === 'role' ? (
        <ConfirmActions
          question={t(promoting ? 'accounts.promoteQuestion' : 'accounts.demoteQuestion', { username })}
          confirmLabel={t('common.confirm')}
          busyLabel={t('common.saving')}
          busy={busy}
          onCancel={() => close('role')}
          onConfirm={() =>
            void run('role', async () => {
              await api.updateAccountRole(account.id, promoting ? 'admin' : 'member');
            })
          }
        />
      ) : asked === 'reset' ? (
        <ConfirmActions
          question={t('accounts.resetQuestion', { username })}
          confirmLabel={t('accounts.resetConfirm')}
          busyLabel={t('accounts.resetting')}
          busy={busy}
          onCancel={() => close('reset')}
          onConfirm={() => void run('reset', async () => setReset(await api.resetAccountPassword(account.id)))}
        />
      ) : asked === 'delete' ? (
        <>
          {hasBooks && (
            <fieldset className="account-books" disabled={busy}>
              <legend>
                {account.sole_trash_count > 0
                  ? t('accounts.booksTrash', { count: account.sole_book_count, trash: account.sole_trash_count })
                  : t('accounts.books', { count: account.sole_book_count })}
              </legend>
              {(['transfer', 'delete'] as const).map((value) => (
                <label key={value}>
                  <input
                    type="radio"
                    name={`${buttonId}-books`}
                    checked={books === value}
                    onChange={() => setBooks(value)}
                  />
                  {t(value === 'transfer' ? 'accounts.transfer' : 'accounts.erase')}
                </label>
              ))}
            </fieldset>
          )}
          <ConfirmActions
            question={t('accounts.deleteQuestion', { username })}
            confirmLabel={t('accounts.deleteConfirm')}
            busyLabel={t('common.deleting')}
            busy={busy}
            onCancel={() => close('delete')}
            onConfirm={() => void run('delete', () => api.deleteAccount(account.id, books))}
          />
        </>
      ) : (
        <>
          {reset && <TemporaryPassword account={reset} />}
          <button type="button" id={`${buttonId}-reset`} className="btn" onClick={() => ask('reset')}>
            {t('accounts.reset')}
          </button>
          <button type="button" id={`${buttonId}-role`} className="btn" onClick={() => ask('role')}>
            {t(promoting ? 'accounts.promote' : 'accounts.demote')}
          </button>
          <button type="button" id={`${buttonId}-delete`} className="btn btn-danger" onClick={() => ask('delete')}>
            {t('accounts.delete')}
          </button>
        </>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function AccountForm({ onCreated, onUnauthorized }: { onCreated: () => Promise<void>; onUnauthorized: () => void }) {
  const t = useTranslate();
  const roleId = useId();
  const hintId = useId();
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<AccountWithPassword | null>(null);
  useEffect(() => setError(null), [t]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (username.trim() === '') {
      setError(t('accounts.usernameMissing'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      setCreated(await api.createAccount(username.trim(), role));
      setUsername('');
      setRole('member');
      await onCreated();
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
      {created && <TemporaryPassword account={created} />}
      <form className="stack" onSubmit={handleSubmit} noValidate>
        <label className="field">
          <span>{t('accounts.username')}</span>
          <input
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
            required
            aria-describedby={hintId}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            disabled={submitting}
          />
        </label>
        <p id={hintId} className="settings-row-hint">
          {t('accounts.usernameHint')}
        </p>
        <div className="field">
          <span id={roleId}>{t('accounts.role')}</span>
          <div className="segmented" role="group" aria-labelledby={roleId}>
            {ROLES.map((value) => (
              <button
                key={value}
                type="button"
                className="segmented-btn"
                aria-pressed={role === value}
                disabled={submitting}
                onClick={() => setRole(value)}
              >
                {t(`accounts.role.${value}`)}
              </button>
            ))}
          </div>
        </div>
        <p className="settings-row-hint">{t('accounts.roleHint')}</p>
        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {t(submitting ? 'accounts.creating' : 'accounts.create')}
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
