import { useSyncExternalStore } from 'react';
import { prepareShares } from '../offline/books';
import { bannerFor, detectDevice, isApple } from './device';
import { isInstalledHere, rememberInstalled } from './installed';
import { forgetOldShares } from './shared';

/** Événement de Chrome et des navigateurs proches, absent des types du DOM. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const HIDDEN_KEY = 'elzevir.install.hidden';
const OPENED_KEY = 'elzevir.install.opened';

export const device = detectDevice(navigator);
/** Page ouverte dans l'application installée, et non dans un onglet. */
export const isStandalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

let promptEvent: InstallPromptEvent | null = null;
let justInstalled = false;

function readNumber(key: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(key) ?? NaN);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function writeNow(key: string): void {
  try {
    window.localStorage.setItem(key, String(Date.now()));
  } catch {
    // localStorage indisponible : le choix vaut pour cette page.
  }
}

let hiddenAt = readNumber(HIDDEN_KEY);

export interface InstallState {
  banner: ReturnType<typeof bannerFor>;
  /** Le navigateur sait ouvrir lui-même la fenêtre d'installation. */
  canPrompt: boolean;
  isInstalled: boolean;
}

function read(): InstallState {
  return {
    banner: bannerFor({ device, isStandalone, isInstalled: isInstalledHere(), isSecure: window.isSecureContext, hiddenAt, now: Date.now() }),
    canPrompt: promptEvent !== null,
    isInstalled: isStandalone || justInstalled,
  };
}

let snapshot = read();
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = read();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useInstall = (): InstallState => useSyncExternalStore(subscribe, () => snapshot);

/** À appeler dès le départ : le navigateur ne propose l'installation qu'une fois. */
export function startInstall(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    promptEvent = event as InstallPromptEvent;
    // Le navigateur ne le propose que si l'application n'est pas, ou plus, installée.
    rememberInstalled(false);
    emit();
  });
  window.addEventListener('appinstalled', () => {
    promptEvent = null;
    justInstalled = true;
    rememberInstalled(true);
    prepareShares();
    emit();
  });
  if (isStandalone && !isApple(device)) rememberInstalled(true);
  if (isInstalledHere()) prepareShares();
  void forgetOldShares();
  emit();
}

/** Ouvre la fenêtre d'installation du système ; faux s'il n'y en a pas. */
export async function promptInstall(): Promise<boolean> {
  const event = promptEvent;
  if (!event) return false;
  // Il ne sert qu'une fois ; après un refus, le navigateur en envoie un autre quand il le veut bien.
  promptEvent = null;
  try {
    await event.prompt();
    await event.userChoice;
    return true;
  } catch {
    return false;
  } finally {
    emit();
  }
}

export function hideBanner(): void {
  hiddenAt = Date.now();
  writeNow(HIDDEN_KEY);
  emit();
}

/** iPhone et iPad : application installée où personne ne s'est encore connecté. */
export const isFirstLaunch = (): boolean => isApple(device) && isStandalone && readNumber(OPENED_KEY) === null;

export function endFirstLaunch(): void {
  if (isFirstLaunch()) writeNow(OPENED_KEY);
}
