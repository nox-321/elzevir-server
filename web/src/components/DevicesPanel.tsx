import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, api, backupFileUrl, formatError, type DeviceBackup, type DeviceInventory } from '../api';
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
  onUnauthorized: () => void;
}

interface DeviceData {
  backups: DeviceBackup[];
  inventories: DeviceInventory[];
}

/** Liseuses connues, avec leur dernier inventaire et leurs sauvegardes. `<bdi>` : ces textes viennent de la liseuse. */
export function DevicesPanel({ notify, onUnauthorized }: DevicesPanelProps) {
  const t = useTranslate();
  const language = useLanguage();
  const [data, setData] = useState<DeviceData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [backups, inventories] = await Promise.all([api.listBackups(), api.listInventories()]);
      setData({ backups, inventories });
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
  const groups = groupBackupsByDevice(data.backups, data.inventories);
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
    const key = group.backups.length > 0 ? 'inventories.forgottenBackups' : 'inventories.forgotten';
    notify('info', t(key, { device: deviceLabel(group) }));
    setData((prev) => prev && { ...prev, inventories: prev.inventories.filter(({ id }) => id !== group.inventory?.id) });
    focusById('settings-devices');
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
      onBackupChange={handleBackupChange}
      onUnauthorized={onUnauthorized}
    />
  ));
}

type BackupChange = (id: number, change: Partial<DeviceBackup> | null) => void;

interface DeviceRowProps {
  group: DeviceGroup;
  onForgotten: () => void;
  onBackupChange: BackupChange;
  onUnauthorized: () => void;
}

function DeviceRow({ group, onForgotten, onBackupChange, onUnauthorized }: DeviceRowProps) {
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

      {inventory && (
        <ForgetDevice
          inventory={inventory}
          hasBackups={backups.length > 0}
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

interface ForgetDeviceProps {
  inventory: DeviceInventory;
  hasBackups: boolean;
  onForgotten: () => void;
  onUnauthorized: () => void;
}

function ForgetDevice({ inventory, hasBackups, onForgotten, onUnauthorized }: ForgetDeviceProps) {
  const t = useTranslate();
  const buttonId = useId();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setAsked(false);
    focusById(buttonId);
  }

  async function forget() {
    setBusy(true);
    setError(null);
    try {
      await api.forgetInventory(inventory.id);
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
          detail={t(hasBackups ? 'inventories.forgetDetailBackups' : 'inventories.forgetDetail')}
          confirmLabel={t('inventories.forgetConfirm')}
          busyLabel={t('common.deleting')}
          busy={busy}
          onCancel={close}
          onConfirm={() => void forget()}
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
