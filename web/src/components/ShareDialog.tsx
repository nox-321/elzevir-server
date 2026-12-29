import { useEffect, useId, useState, type FormEvent } from 'react';
import { api, formatError, type Share, type ShareAccount } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { sameShare, type ShareScope } from '../sharing';
import { Modal } from './Modal';

interface ShareDialogProps {
  title: string;
  /** Livre concerné : son partage actuel est coché d'avance. `null` : plusieurs livres. */
  bookId: number | null;
  /** Livres d'un autre compte, laissés de côté. */
  skipped?: number;
  /** Ce que perdent ceux qui ne le verront plus. */
  consequence: string;
  onSubmit: (share: Share, previous: Share | null) => void;
  onClose: () => void;
}

const SCOPES: readonly ShareScope[] = ['none', 'all', 'chosen'];
/** Au-delà, un champ réduit la liste des comptes. */
const FILTER_FROM = 9;

/** Avec qui partager un ou plusieurs livres : personne, tous les comptes, ou des comptes choisis. */
export function ShareDialog({ title, bookId, skipped = 0, consequence, onSubmit, onClose }: ShareDialogProps) {
  const t = useTranslate();
  const name = useId();
  const [accounts, setAccounts] = useState<ShareAccount[] | null>(null);
  const [previous, setPrevious] = useState<Share | null>(null);
  const [scope, setScope] = useState<ShareScope | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [filter, setFilter] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    Promise.all([api.listShareAccounts(), bookId === null ? null : api.getBookShare(bookId)])
      .then(([found, share]) => {
        if (!current) return;
        setAccounts(found);
        setPrevious(share);
        if (share === null) return;
        setScope(share === 'all' ? 'all' : share.length > 0 ? 'chosen' : 'none');
        setChosen(new Set(share === 'all' ? [] : share));
      })
      .catch((err: unknown) => current && setError(formatError(err)));
    return () => {
      current = false;
    };
  }, [bookId]);

  const share: Share | null = scope === null ? null : scope === 'all' ? 'all' : scope === 'none' ? [] : [...chosen];
  const ready = share !== null && !(scope === 'chosen' && chosen.size === 0) && !(previous !== null && sameShare(share, previous));
  const shown = accounts?.filter(({ username }) => username.toLowerCase().includes(filter.trim().toLowerCase())) ?? [];

  function toggle(id: number, checked: boolean) {
    setChosen((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (ready && share !== null) onSubmit(share, previous);
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form className="share-form" onSubmit={handleSubmit}>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {skipped > 0 && <p className="muted">{t('selection.skipped', { count: skipped })}</p>}
        {accounts === null ? (
          !error && <p className="muted">{t('share.loading')}</p>
        ) : accounts.length === 0 ? (
          <p className="muted">{t('share.nobody')}</p>
        ) : (
          <>
            <fieldset className="share-scopes">
              <legend className="sr-only">{t('share.with')}</legend>
              {SCOPES.map((value) => (
                <label key={value} className="share-option">
                  <input type="radio" name={name} checked={scope === value} onChange={() => setScope(value)} />
                  <span>{t(`share.scope.${value}`)}</span>
                </label>
              ))}
            </fieldset>
            {scope === 'chosen' && (
              <fieldset className="share-accounts">
                <legend className="sr-only">{t('share.accounts')}</legend>
                {accounts.length >= FILTER_FROM && (
                  <input type="search" aria-label={t('share.filter')} placeholder={t('share.filter')} value={filter} onChange={(event) => setFilter(event.target.value)} />
                )}
                {shown.map(({ id, username }) => (
                  <label key={id} className="share-option">
                    <input type="checkbox" checked={chosen.has(id)} onChange={(event) => toggle(id, event.target.checked)} />
                    <span>{username}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <p className="field-hint">{consequence}</p>
          </>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready}>
            {t('common.save')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
