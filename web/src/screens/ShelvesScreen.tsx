import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, api, formatError, type ShelfRule, type ShelfSummary } from '../api';
import { ConfirmActions } from '../components/ConfirmActions';
import { PencilIcon, ShelfIcon, TrashIcon } from '../components/Icons';
import type { Notify } from '../components/Notice';
import { ShelfRuleFields } from '../components/ShelfRuleFields';
import { focusById } from '../focus';
import { formatBookCount, formatShelfRule } from '../format';
import { useTranslate } from '../i18n/useTranslate';

interface ShelvesScreenProps {
  onOpenShelf: (shelfId: number) => void;
  notify: Notify;
  onUnauthorized: () => void;
}

export function ShelvesScreen({ onOpenShelf, notify, onUnauthorized }: ShelvesScreenProps) {
  const t = useTranslate();
  const [shelves, setShelves] = useState<ShelfSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  /** Étagère en cours de modification ; une seule à la fois. */
  const [active, setActive] = useState<{ id: number; mode: 'rename' | 'delete'; name: string; rule: ShelfRule | null } | null>(null);
  /** Règle de l'étagère à créer ; `null` : rangée à la main. */
  const [newRule, setNewRule] = useState<ShelfRule | null>(null);
  const [busy, setBusy] = useState(false);

  const handleError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    },
    [onUnauthorized],
  );

  const loadShelves = useCallback(async () => {
    setError(null);
    try {
      setShelves(await api.listShelves());
    } catch (err) {
      handleError(err);
    }
  }, [handleError]);

  useEffect(() => {
    void loadShelves();
  }, [loadShelves]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  function open(shelf: ShelfSummary, mode: 'rename' | 'delete') {
    setError(null);
    setActive({ id: shelf.id, mode, name: shelf.name, rule: shelf.rule });
  }

  function close() {
    if (!active) return;
    setError(null);
    setActive(null);
    focusById(`shelf-${active.mode}-${active.id}`);
  }

  function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newName.trim();
    if (!name) {
      setError(t('shelves.nameEmpty'));
      return;
    }
    if (newRule && Object.keys(newRule).length === 0) {
      setError(t('shelves.ruleEmpty'));
      return;
    }
    void run(async () => {
      const created = await api.createShelf(name, newRule);
      setShelves((prev) => [...(prev ?? []), created]);
      setNewName('');
      setNewRule(null);
      notify('info', t('shelves.created', { name: created.name }));
    });
  }

  function handleRename(event: FormEvent<HTMLFormElement>, shelfId: number, rawName: string, rule: ShelfRule | null) {
    event.preventDefault();
    const name = rawName.trim();
    if (!name) {
      setError(t('shelves.nameEmpty'));
      return;
    }
    if (rule && Object.keys(rule).length === 0) {
      setError(t('shelves.ruleEmpty'));
      return;
    }
    void run(async () => {
      const updated = await api.updateShelf(shelfId, { name, ...(rule ? { rule } : {}) });
      setShelves((prev) => prev && prev.map((shelf) => (shelf.id === updated.id ? updated : shelf)));
      close();
    });
  }

  function handleDelete(shelf: ShelfSummary) {
    void run(async () => {
      await api.deleteShelf(shelf.id);
      setShelves((prev) => prev && prev.filter((item) => item.id !== shelf.id));
      setActive(null);
      notify('info', t('shelves.deleted', { name: shelf.name }));
      focusById('shelves-title');
    });
  }

  return (
    <div className="narrow-screen">
      <h1 id="shelves-title" tabIndex={-1}>
        {t('shelves.title')}
      </h1>

      {shelves !== null && (
        <form className="shelf-new" onSubmit={handleCreate}>
          <div className="shelf-create-form">
            <label className="field">
              <span>{t('shelves.new')}</span>
              <input type="text" maxLength={60} value={newName} onChange={(event) => setNewName(event.target.value)} />
            </label>
            <button type="submit" className="btn btn-primary">
              {t('shelves.create')}
            </button>
          </div>
          <label className="check-row">
            <input type="checkbox" checked={newRule !== null} onChange={(event) => setNewRule(event.target.checked ? {} : null)} />
            <span>{t('shelves.automatic')}</span>
          </label>
          {newRule && <ShelfRuleFields id="new-rule" rule={newRule} onChange={setNewRule} />}
        </form>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {shelves === null ? (
        error ? (
          <button type="button" className="btn retry-btn" onClick={() => void loadShelves()}>
            {t('common.retry')}
          </button>
        ) : (
          <p className="muted">{t('shelves.loading')}</p>
        )
      ) : shelves.length === 0 ? (
        <div className="card empty-state">
          <p>{t('shelves.empty')}</p>
        </div>
      ) : (
        <ul className="card-list">
          {shelves.map((shelf) => {
            const mode = active?.id === shelf.id ? active.mode : null;
            return (
              <li key={shelf.id} className="card shelf-item">
                {active && mode === 'rename' ? (
                  <form
                    className="shelf-rename-form"
                    onSubmit={(event) => handleRename(event, shelf.id, active.name, active.rule)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') close();
                    }}
                  >
                    <label className="field">
                      <span>{t('shelves.newName')}</span>
                      <input
                        type="text"
                        maxLength={60}
                        autoFocus
                        value={active.name}
                        onChange={(event) => setActive({ ...active, name: event.target.value })}
                      />
                    </label>
                    {active.rule && <ShelfRuleFields id={`rule-${shelf.id}`} rule={active.rule} onChange={(rule) => setActive({ ...active, rule })} />}
                    <div className="shelf-rename-actions">
                      <button type="button" className="btn" onClick={close}>
                        {t('common.cancel')}
                      </button>
                      <button type="submit" className="btn btn-primary">
                        {t('common.save')}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="shelf-row">
                    <button type="button" className="shelf-open" onClick={() => onOpenShelf(shelf.id)}>
                      <ShelfIcon size={22} />
                      <span className="shelf-text">
                        <span className="shelf-name">{shelf.name}</span>
                        <span className="muted">{formatBookCount(shelf.book_count)}</span>
                        {shelf.rule && <span className="muted">{formatShelfRule(shelf.rule)}</span>}
                      </span>
                    </button>
                    <button
                      type="button"
                      id={`shelf-rename-${shelf.id}`}
                      className="btn-plain shelf-action"
                      aria-label={t(shelf.rule ? 'shelves.editNamed' : 'shelves.renameNamed', { name: shelf.name })}
                      onClick={() => open(shelf, 'rename')}
                    >
                      <PencilIcon size={20} />
                    </button>
                    <button
                      type="button"
                      id={`shelf-delete-${shelf.id}`}
                      className="btn-plain shelf-action"
                      aria-label={t('shelves.deleteNamed', { name: shelf.name })}
                      onClick={() => open(shelf, 'delete')}
                    >
                      <TrashIcon size={20} />
                    </button>
                  </div>
                )}
                {mode === 'delete' && (
                  <ConfirmActions
                    question={t('shelves.deleteQuestion')}
                    confirmLabel={t('common.confirm')}
                    busyLabel={t('common.deleting')}
                    busy={busy}
                    onCancel={close}
                    onConfirm={() => handleDelete(shelf)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
