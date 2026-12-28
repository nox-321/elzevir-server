import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, api, backupFileUrl, formatError, type DeviceAccess, type DeviceBackup, type DeviceInventory } from '../api';
import { backupFileLabel, deviceLabel, groupBackupsByDevice, type DeviceGroup } from '../backups';
import { focusById } from '../focus';
import { capitalize, formatElapsed, formatFileSize, formatMoment } from '../format';
import { RichText } from '../i18n/RichText';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { ConfirmActions } from './ConfirmActions';
import { CheckIcon, ChevronIcon } from './Icons';
import type { Notify } from './Notice';
import { SettingsRow } from './SettingsRow';

interface DevicesPanelProps {
  notify: Notify;
  /** Une liseuse a été renommée ou oubliée. */
  onChanged: () => void;
  onUnauthorized: () => void;
}

interface DeviceData {
  backups: DeviceBackup[];
  inventories: DeviceInventory[];
  accesses: DeviceAccess[];
}

/** Liseuses connues, avec leur dernier inventaire et leurs sauvegardes. `<bdi>` : ces textes viennent de la liseuse. */
export function DevicesPanel({ notify, onChanged, onUnauthorized }: DevicesPanelProps) {
  const t = useTranslate();
  const language = useLanguage();
  const [data, setData] = useState<DeviceData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [backups, inventories, accesses] = await Promise.all([api.listBackups(), api.listInventories(), api.listDeviceAccesses()]);
      setData({ backups, inventories, accesses });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
  }, [onUnauthorized]);

  // Relue si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    void load();
  }, [load, language]);

  if (error) {
    return (
      <div className="backup-message">
        <p className="form-error" role="alert">
          {error}
        </p>
        <button type="button" className="btn" onClick={() => void load()}>
          {t('common.retry')}
        </button>
      </div>
    );
  }
  if (!data) return <p className="backup-message muted">{t('devices.loading')}</p>;
  const groups = groupBackupsByDevice(data.backups, data.inventories, data.accesses);
  if (groups.length === 0) {
    return (
      <div className="backup-message">
        <p>{t('devices.empty')}</p>
        <p className="muted">
          <RichText text={t('inventories.howTo')} />
        </p>
        <p className="muted">
          <RichText text={t('backups.howTo')} />
        </p>
      </div>
    );
  }

  function handleForgotten(group: DeviceGroup) {
    const { device_id, backups, inventory } = group;
    const key = backups.length > 0 ? (device_id === null ? 'inventories.forgottenBackups' : 'devices.forgottenBackups') : 'inventories.forgotten';
    notify('info', t(key, { device: deviceLabel(group) }));
    if (device_id === null) {
      setData((prev) => prev && { ...prev, inventories: prev.inventories.filter(({ id }) => id !== inventory?.id) });
    } else {
      onChanged();
      void load();
    }
    focusById('settings-devices');
  }

  function handleRenamed(name: string) {
    notify('info', t('devices.renamed', { device: name }));
    onChanged();
    void load();
  }

  /** `null` : sauvegarde supprimée. */
  function handleBackupChange(id: number, change: Partial<DeviceBackup> | null) {
    setData(
      (prev) =>
        prev && {
          ...prev,
          backups: prev.backups.flatMap((backup) => (backup.id !== id ? [backup] : change ? [{ ...backup, ...change }] : [])),
        },
    );
    if (change) return;
    notify('info', t('backups.deleted'));
    focusById('settings-devices');
  }

  return groups.map((group) => (
    <DeviceRow
      key={group.key}
      group={group}
      onForgotten={() => handleForgotten(group)}
      onRenamed={handleRenamed}
      onBackupChange={handleBackupChange}
      onUnauthorized={onUnauthorized}
    />
  ));
}

type BackupChange = (id: number, change: Partial<DeviceBackup> | null) => void;

interface DeviceRowProps {
  group: DeviceGroup;
  onForgotten: () => void;
  onRenamed: (name: string) => void;
  onBackupChange: BackupChange;
  onUnauthorized: () => void;
}

function DeviceRow({ group, onForgotten, onRenamed, onBackupChange, onUnauthorized }: DeviceRowProps) {
  const t = useTranslate();
  const { backups, inventory, model, device_id } = group;
  const label = deviceLabel(group);
  const [latest] = backups;
  const activity = t('devices.activity', { elapsed: formatElapsed(group.last_activity) });
  const origin = device_id === null ? t('devices.unidentified') : model;
  return (
    <SettingsRow
      title={<bdi>{label}</bdi>}
      status={
        latest && (
          <span className="backup-latest">
            <CheckIcon />
            {t('backups.latest', { elapsed: formatElapsed(latest.created_at) })}
          </span>
        )
      }
      hint={origin && origin !== label ? t('devices.hint', { origin, activity }) : activity}
    >
      {device_id === null && <p className="settings-row-hint">{t('devices.unidentifiedNote')}</p>}
      {device_id !== null && <RenameDevice deviceId={device_id} name={label} onRenamed={onRenamed} onUnauthorized={onUnauthorized} />}

      <h4 className="settings-guide-title">{t('inventories.title')}</h4>
      {inventory ? (
        <>
          <p>
            {t('inventories.summary', {
              matched: t('inventories.matched', { count: inventory.matched }),
              unknown: t('inventories.unknown', { count: inventory.unknown }),
            })}
          </p>
          <p>{t('inventories.received', { moment: formatMoment(inventory.received_at) })}</p>
          <p className="settings-row-hint">{t('inventories.note')}</p>
        </>
      ) : (
        <p className="muted">{t('inventories.none')}</p>
      )}

      <h4 className="settings-guide-title">{t('backups.title')}</h4>
      {latest ? (
        <>
          <ul className="backup-list">
            {backups.map((backup) => (
              <li key={backup.id}>
                <BackupDetails backup={backup} onChange={onBackupChange} onUnauthorized={onUnauthorized} />
              </li>
            ))}
          </ul>
          <p className="settings-row-hint">{t('backups.note')}</p>
        </>
      ) : (
        <p className="muted">{t('backups.none')}</p>
      )}

      {(inventory || group.paired) && (
        <ForgetDevice
          forget={() => (device_id === null ? api.forgetInventory(inventory?.id ?? 0) : api.forgetDevice(device_id))}
          detail={
            device_id !== null
              ? t(backups.length > 0 ? 'devices.forgetDetailBackups' : 'devices.forgetDetail')
              : t(backups.length > 0 ? 'inventories.forgetDetailBackups' : 'inventories.forgetDetail')
          }
          onForgotten={onForgotten}
          onUnauthorized={onUnauthorized}
        />
      )}
    </SettingsRow>
  );
}

interface BackupDetailsProps {
  backup: DeviceBackup;
  onChange: BackupChange;
  onUnauthorized: () => void;
}

function BackupDetails({ backup, onChange, onUnauthorized }: BackupDetailsProps) {
  const t = useTranslate();
  const labelId = useId();
  const deleteId = useId();
  const [label, setLabel] = useState(backup.label ?? '');
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const moment = capitalize(formatMoment(backup.created_at));
  const name = backup.label ?? moment;

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
    setBusy(false);
  }

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const changed = await api.updateBackup(backup.id, { label });
      setLabel(changed.label ?? '');
      onChange(backup.id, { label: changed.label });
    });
  }

  function togglePin() {
    void run(async () => {
      const { pinned } = await api.updateBackup(backup.id, { pinned: !backup.pinned });
      onChange(backup.id, { pinned });
    });
  }

  function remove() {
    void run(async () => {
      try {
        await api.deleteBackup(backup.id, backup.pinned);
      } catch (err) {
        // Déjà supprimée depuis un autre appareil : le résultat voulu est atteint.
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
      onChange(backup.id, null);
    });
  }

  return (
    <details>
      <summary>
        <span className="settings-row-text">
          <span className="backup-date">
            <bdi>{name}</bdi>
            {backup.pinned && <span className="backup-pinned">{t('backups.pinned')}</span>}
          </span>
          <span className="settings-row-hint">
            {backup.label && `${moment} · `}
            {formatFileSize(backup.size)} · KOReader <bdi>{backup.koreader_version}</bdi>
          </span>
        </span>
        <ChevronIcon />
      </summary>
      <ul className="backup-files">
        {backup.files.map((file) => (
          <li key={file}>{backupFileLabel(file)}</li>
        ))}
      </ul>
      <div className="backup-manage">
        <form className="field" onSubmit={rename} noValidate>
          <label htmlFor={labelId}>{t('backups.label')}</label>
          <div className="copy-row">
            <input id={labelId} type="text" autoComplete="off" maxLength={40} value={label} onChange={(event) => setLabel(event.target.value)} />
            <button type="submit" className="btn" disabled={busy || label.trim() === (backup.label ?? '')}>
              {t('common.save')}
            </button>
          </div>
        </form>
        {asked ? (
          <ConfirmActions
            question={t(backup.pinned ? 'backups.deletePinnedQuestion' : 'backups.deleteQuestion', { name })}
            detail={t('backups.deleteDetail')}
            confirmLabel={t(backup.pinned ? 'backups.deletePinned' : 'common.delete')}
            busyLabel={t('common.deleting')}
            busy={busy}
            onCancel={() => {
              setAsked(false);
              focusById(deleteId);
            }}
            onConfirm={remove}
          />
        ) : (
          <div className="pairing-actions">
            <button type="button" className="btn" disabled={busy} onClick={togglePin}>
              {t(backup.pinned ? 'backups.unpin' : 'backups.pin')}
            </button>
            <a className="btn" href={backupFileUrl(backup.id)} download>
              {t('backups.download')}
            </a>
            <button type="button" id={deleteId} className="btn btn-danger" disabled={busy} onClick={() => setAsked(true)}>
              {t('common.delete')}
            </button>
          </div>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}

interface RenameDeviceProps {
  deviceId: string;
  name: string;
  onRenamed: (name: string) => void;
  onUnauthorized: () => void;
}

function RenameDevice({ deviceId, name, onRenamed, onUnauthorized }: RenameDeviceProps) {
  const t = useTranslate();
  const id = useId();
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(name), [name]);

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.renameDevice(deviceId, draft.trim());
      onRenamed(draft.trim());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
    setBusy(false);
  }

  return (
    <form className="field" onSubmit={(event) => void rename(event)} noValidate>
      <label htmlFor={id}>{t('devices.name')}</label>
      <div className="copy-row">
        <input id={id} type="text" autoComplete="off" maxLength={40} value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" className="btn" disabled={busy || draft.trim() === '' || draft.trim() === name}>
          {t('common.save')}
        </button>
      </div>
      <p className="settings-row-hint">{t('devices.nameHint')}</p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

interface ForgetDeviceProps {
  forget: () => Promise<void>;
  /** Ce que la personne perd et ce qu'elle garde. */
  detail: string;
  onForgotten: () => void;
  onUnauthorized: () => void;
}

function ForgetDevice({ forget, detail, onForgotten, onUnauthorized }: ForgetDeviceProps) {
  const t = useTranslate();
  const buttonId = useId();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setAsked(false);
    focusById(buttonId);
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await forget();
      onForgotten();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      // Déjà oubliée depuis un autre appareil : le résultat voulu est atteint.
      if (err instanceof ApiError && err.status === 404) {
        onForgotten();
        return;
      }
      setBusy(false);
      setError(formatError(err));
      close();
    }
  }

  return (
    <>
      {asked ? (
        <ConfirmActions
          question={t('inventories.forgetQuestion')}
          detail={detail}
          confirmLabel={t('inventories.forgetConfirm')}
          busyLabel={t('common.deleting')}
          busy={busy}
          onCancel={close}
          onConfirm={() => void confirm()}
        />
      ) : (
        <button type="button" id={buttonId} className="btn btn-danger" onClick={() => setAsked(true)}>
          {t('inventories.forget')}
        </button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
