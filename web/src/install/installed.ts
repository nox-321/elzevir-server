const INSTALLED_KEY = 'elzevir.installed';

/**
 * L'application est installée sur cet appareil, et le système peut lui partager des fichiers. Jamais vrai sur iPhone et iPad, qui ne le
 * permettent pas.
 */
export function isInstalledHere(): boolean {
  try {
    return window.localStorage.getItem(INSTALLED_KEY) !== null;
  } catch {
    return false;
  }
}

export function rememberInstalled(installed: boolean): void {
  try {
    if (installed) window.localStorage.setItem(INSTALLED_KEY, '1');
    else window.localStorage.removeItem(INSTALLED_KEY);
  } catch {
    // localStorage indisponible : on le saura au prochain lancement.
  }
}
