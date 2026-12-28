import type { DeviceAccess, DeviceBackup, DeviceInventory, DeviceSource } from './api';
import { t } from './i18n/language';

type FileKind = 'reader' | 'gestures' | 'hotkeys' | 'simpleui' | 'readerMenu' | 'libraryMenu' | 'elzevir';

/** Fichiers envoyés par le plugin KOReader elzevir-companion : à accorder avec sa liste `Settings.FILES` (`docs/COMPANION.md`). */
const FILE_KINDS: ReadonlyMap<string, FileKind> = new Map([
  ['settings.reader', 'reader'],
  ['settings/gestures', 'gestures'],
  ['settings/hotkeys', 'hotkeys'],
  ['settings/simpleui/sui_settings', 'simpleui'],
  ['settings/reader_menu_order', 'readerMenu'],
  ['settings/filemanager_menu_order', 'libraryMenu'],
  ['settings/elzevir', 'elzevir'],
]);

/** Nom en clair d'un fichier de réglages ; un fichier inconnu garde son nom, pour rester identifiable. */
export function backupFileLabel(name: string): string {
  const kind = FILE_KINDS.get(name);
  return kind ? t(`backups.file.${kind}`) : t('backups.file.other', { name });
}

/** Nom choisi par la liseuse ; repli s'il ne contient aucun caractère visible. */
export function backupDeviceLabel(device: string): string {
  return /[^\s\p{C}]/u.test(device) ? device : t('backups.unnamedDevice');
}

/** Nom d'une liseuse, suivi de son modèle, ou de « non identifiée », si une autre de `others` porte le même nom. */
export function deviceLabel(source: DeviceSource, others: readonly DeviceSource[] = []): string {
  const label = backupDeviceLabel(source.name ?? source.device);
  const model = source.device_id === null ? t('devices.unidentified') : source.model;
  const ambiguous = others.some((other) => deviceKey(other) !== deviceKey(source) && deviceLabel(other) === label);
  return ambiguous && model && model !== label ? t('devices.nameAndModel', { name: label, model }) : label;
}

/** Distingue deux liseuses de même nom, et une liseuse identifiée des données sans identifiant. */
export function deviceKey({ device_id, device }: Pick<DeviceSource, 'device_id' | 'device'>): string {
  return device_id ? `id:${device_id}` : `name:${device}`;
}

export interface DeviceGroup extends DeviceSource {
  key: string;
  /** La plus récente d'abord. */
  backups: DeviceBackup[];
  inventory: DeviceInventory | null;
  /** Associée par un code, et pas révoquée. */
  paired: boolean;
  /** Dernier passage, sauvegarde ou inventaire : epoch en secondes. */
  last_activity: number;
}

/** Regroupe par liseuse les sauvegardes, de la plus récente à la plus ancienne, les inventaires et les accès ; la dernière active d'abord. */
export function groupBackupsByDevice(
  backups: readonly DeviceBackup[],
  inventories: readonly DeviceInventory[] = [],
  accesses: readonly DeviceAccess[] = [],
): DeviceGroup[] {
  const groups = new Map<string, DeviceGroup>();
  function groupOf({ device, device_id, name, model }: DeviceSource, seenAt: number): DeviceGroup {
    const key = deviceKey({ device, device_id });
    const group = groups.get(key) ?? { key, device, device_id, name, model, backups: [], inventory: null, paired: false, last_activity: seenAt };
    group.last_activity = Math.max(group.last_activity, seenAt);
    groups.set(key, group);
    return group;
  }
  for (const backup of backups) groupOf(backup, backup.created_at).backups.push(backup);
  for (const inventory of inventories) groupOf(inventory, inventory.received_at).inventory = inventory;
  // Une liseuse tout juste associée n'a encore rien envoyé ; un accès sans identité se gère dans « Associer une liseuse ».
  for (const { device_id, name, model, created_at, last_used_at } of accesses) {
    if (device_id !== null) groupOf({ device: name, device_id, name, model }, last_used_at ?? created_at).paired = true;
  }
  return [...groups.values()].sort((a, b) => b.last_activity - a.last_activity);
}
