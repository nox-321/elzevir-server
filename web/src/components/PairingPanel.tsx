import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ApiError, api, formatError, type DeviceAccess, type PendingPairing } from '../api';
import { backupDeviceLabel } from '../backups';
import { focusById } from '../focus';
import { formatElapsed } from '../format';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { ConfirmActions } from './ConfirmActions';

/** La liseuse vient chercher son accès toutes les 5 secondes. */
const CHECK_MS = 2_000;
const MAX_CHECKS = 15;

/** Liseuse confirmée ; `after` : dernier accès connu avant elle, pour reconnaître le sien. */
interface Confirmed {
  name: string;
  after: number;
  state: 'waiting' | 'paired' | 'missing';
}

/** Associe une liseuse avec le code qu'elle affiche, et liste les accès du compte. `<bdi>` : ces textes viennent de la liseuse. */
export function PairingPanel({ version, onUnauthorized }: { /** Relit les accès quand elle change. */ version: number; onUnauthorized: () => void }) {
  const t = useTranslate();
  const language = useLanguage();
  const listId = useId();
  const codeId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const [accesses, setAccesses] = useState<DeviceAccess[] | null>(null);
  const [code, setCode] = useState('');
  const [found, setFound] = useState<PendingPairing | null>(null);
  const [confirmed, setConfirmed] = useState<Confirmed | null>(null);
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
  const load = useCallback(async () => {
    const list = await api.listDeviceAccesses();
    setAccesses(list);
    return list;
  }, []);

  // Relue si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    void run(async () => void (await load()));
  }, [run, load, language, version]);

  // Le focus va sur « Annuler » : un double appui sur « Continuer » ne doit rien associer.
  useEffect(() => {
    if (found) cancelRef.current?.focus();
  }, [found]);

  const waitingAfter = confirmed?.state === 'waiting' ? confirmed.after : null;
  useEffect(() => {
    if (waitingAfter === null) return undefined;
    let checks = 0;
    let timer = 0;
    let stopped = false;
    const settle = (state: Confirmed['state']) => setConfirmed((prev) => prev && { ...prev, state });
    async function check(after: number) {
      checks += 1;
      let paired = false;
      try {
        paired = (await load()).some(({ id }) => id > after);
      } catch {
        // Réseau coupé un instant : la vérification suivante le dira.
      }
      if (stopped) return;
      if (paired) settle('paired');
      else if (checks >= MAX_CHECKS) settle('missing');
      else timer = window.setTimeout(() => void check(after), CHECK_MS);
    }
    timer = window.setTimeout(() => void check(waitingAfter), CHECK_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [waitingAfter, load]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (code.trim() === '') {
      setError(t('pairing.codeMissing'));
      return;
    }
    setConfirmed(null);
    void run(async () => setFound(await api.findPairing(code)));
  }

  function cancel() {
    setFound(null);
    setError(null);
    focusById(codeId);
  }

  function confirm() {
    void run(async () => {
      try {
        const after = Math.max(0, ...(await load()).map(({ id }) => id));
        const { name } = await api.confirmPairing(code);
        setConfirmed({ name: backupDeviceLabel(name), after, state: 'waiting' });
        setCode('');
      } finally {
        // Un code refusé à cette étape a expiré : il faut en saisir un autre.
        setFound(null);
        focusById(codeId);
      }
    });
  }

  function revoke(id: number) {
    void run(async () => {
      try {
        await api.revokeDeviceAccess(id);
      } catch (err) {
        // Déjà révoqué depuis un autre appareil : le résultat voulu est atteint.
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
      setAsked(null);
      setConfirmed(null);
      await load();
      focusById(listId);
    });
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !busy) cancel();
  }

  return (
    <>
      <p className="muted">{t('pairing.intro')}</p>
      <form className="stack" onSubmit={handleSubmit} noValidate>
        <div className="field">
          <label htmlFor={codeId}>{t('pairing.code')}</label>
          <input
            id={codeId}
            className="pairing-code"
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            maxLength={12}
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
            disabled={busy || found !== null}
          />
        </div>
        <p className="settings-warning">{t('pairing.warning')}</p>
        {!found && (
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {t('pairing.continue')}
          </button>
        )}
      </form>

      {found && (
        <div className="pairing-found" role="group" aria-label={t('pairing.question')} onKeyDown={handleKeyDown}>
          <p>{t('pairing.question')}</p>
          <p>
            <bdi className="settings-row-title">{backupDeviceLabel(found.name)}</bdi>
            <bdi className="settings-row-hint">{backupDeviceLabel(found.model)}</bdi>
          </p>
          <p className="muted">{t(found.replaces ? 'pairing.replaces' : 'pairing.grants')}</p>
          <div className="pairing-actions">
            <button type="button" className="btn" ref={cancelRef} disabled={busy} onClick={cancel}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={confirm}>
              {t(busy ? 'pairing.confirming' : 'pairing.confirm')}
            </button>
          </div>
        </div>
      )}
      <div role="status">{confirmed && <p>{t(`pairing.${confirmed.state}`, { name: confirmed.name })}</p>}</div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <h4 className="settings-guide-title">{t('pairing.list')}</h4>
      <div id={listId} tabIndex={-1}>
        {accesses?.length === 0 && <p className="muted">{t('pairing.none')}</p>}
        {accesses && accesses.length > 0 && (
          <ul className="token-list" aria-label={t('pairing.list')}>
            {accesses.map((access) => {
              const name = backupDeviceLabel(access.name);
              const created = formatElapsed(access.created_at);
              return (
                <li key={access.id}>
                  <span className="settings-row-text">
                    <bdi className="settings-row-title">{name}</bdi>
                    {access.model !== access.name && <bdi className="settings-row-hint">{backupDeviceLabel(access.model)}</bdi>}
                    <span className="settings-row-hint">
                      {access.last_used_at === null
                        ? t('pairing.neverUsed', { created })
                        : t('pairing.used', { created, used: formatElapsed(access.last_used_at) })}
                    </span>
                  </span>
                  {asked === access.id ? (
                    <ConfirmActions
                      question={t('pairing.revokeQuestion', { name })}
                      detail={t('pairing.revokeDetail')}
                      confirmLabel={t('pairing.revoke')}
                      busyLabel={t('common.deleting')}
                      busy={busy}
                      onCancel={() => {
                        setAsked(null);
                        focusById(`${listId}-${access.id}`);
                      }}
                      onConfirm={() => revoke(access.id)}
                    />
                  ) : (
                    <button
                      type="button"
                      id={`${listId}-${access.id}`}
                      className="btn btn-danger"
                      aria-label={t('pairing.revokeNamed', { name })}
                      onClick={() => setAsked(access.id)}
                    >
                      {t('pairing.revoke')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
