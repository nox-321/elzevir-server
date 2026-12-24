import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, api, formatError, type ProviderToken } from '../api';
import { focusById } from '../focus';
import { formatElapsed } from '../format';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { ConfirmActions } from './ConfirmActions';
import { CopyField } from './CopyField';

/** Jetons avec lesquels un programme externe dépose des livres dans la bibliothèque du compte. */
export function TokensPanel({ onUnauthorized }: { onUnauthorized: () => void }) {
  const t = useTranslate();
  const language = useLanguage();
  const listId = useId();
  const [tokens, setTokens] = useState<ProviderToken[] | null>(null);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [name, setName] = useState('');
  const [asked, setAsked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (task: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      try {
        await task();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) onUnauthorized();
        else setError(formatError(err));
      } finally {
        setBusy(false);
      }
    },
    [onUnauthorized],
  );
  const load = useCallback(async () => setTokens(await api.listProviderTokens()), []);

  // Relue si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    void run(load);
  }, [run, load, language]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (name.trim() === '') {
      setError(t('tokens.nameMissing'));
      return;
    }
    void run(async () => {
      setCreated(await api.createProviderToken(name.trim()));
      setName('');
      await load();
    });
  }

  function revoke(id: number) {
    void run(async () => {
      try {
        await api.revokeProviderToken(id);
      } catch (err) {
        // Déjà révoqué depuis un autre appareil : le résultat voulu est atteint.
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
      setAsked(null);
      setCreated(null);
      await load();
      focusById(listId);
    });
  }

  return (
    <>
      <p className="muted">{t('tokens.intro')}</p>
      <CopyField label={t('tokens.address')} value={`${window.location.origin}/provider/v1/books`} />

      <div id={listId} tabIndex={-1}>
        {tokens?.length === 0 && <p className="muted">{t('tokens.none')}</p>}
        {tokens && tokens.length > 0 && (
          <ul className="token-list">
            {tokens.map((token) => (
              <li key={token.id}>
                <span className="settings-row-text">
                  <bdi className="settings-row-title">{token.name}</bdi>
                  <span className="settings-row-hint">
                    {token.last_used_at === null
                      ? t('tokens.neverUsed', { created: formatElapsed(token.created_at) })
                      : t('tokens.used', { created: formatElapsed(token.created_at), used: formatElapsed(token.last_used_at) })}
                  </span>
                </span>
                {asked === token.id ? (
                  <ConfirmActions
                    question={t('tokens.revokeQuestion', { name: token.name })}
                    detail={t('tokens.revokeDetail')}
                    confirmLabel={t('tokens.revoke')}
                    busyLabel={t('common.deleting')}
                    busy={busy}
                    onCancel={() => {
                      setAsked(null);
                      focusById(`${listId}-${token.id}`);
                    }}
                    onConfirm={() => revoke(token.id)}
                  />
                ) : (
                  <button
                    type="button"
                    id={`${listId}-${token.id}`}
                    className="btn btn-danger"
                    aria-label={t('tokens.revokeNamed', { name: token.name })}
                    onClick={() => setAsked(token.id)}
                  >
                    {t('tokens.revoke')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {created && (
        <div className="stack settings-key account-password" role="status">
          <CopyField label={t('tokens.value', { name: created.name })} value={created.token} />
          <p className="muted">{t('tokens.once')}</p>
        </div>
      )}
      <form className="stack" onSubmit={handleSubmit} noValidate>
        <label className="field">
          <span>{t('tokens.name')}</span>
          <input type="text" autoComplete="off" maxLength={60} required value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
        </label>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {t('tokens.create')}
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
