import { useCallback, useEffect, useId, useState } from 'react';
import { ApiError, api, formatError, type DeviceBackup, type DeviceInventory } from '../api';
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

  return groups.map((group) => (
    <DeviceRow key={group.key} group={group} onForgotten={() => handleForgotten(group)} onUnauthorized={onUnauthorized} />
  ));
}

interface DeviceRowProps {
  group: DeviceGroup;
  onForgotten: () => void;
  onUnauthorized: () => void;
}

function DeviceRow({ group, onForgotten, onUnauthorized }: DeviceRowProps) {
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
                <BackupDetails backup={backup} />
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

function BackupDetails({ backup }: { backup: DeviceBackup }) {
  return (
    <details>
      <summary>
        <span className="settings-row-text">
          <span className="backup-date">{capitalize(formatMoment(backup.created_at))}</span>
          <span className="settings-row-hint">
            {formatFileSize(backup.size)} · KOReader <bdi>{backup.koreader_version}</bdi>
          </span>
        </span>
        <ChevronIcon />
      </summary>
      <ul className="backup-files">
        {backup.files.map((name) => (
          <li key={name}>{backupFileLabel(name)}</li>
        ))}
      </ul>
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
