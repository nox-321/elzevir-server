export const THEME_CHOICES = ['system', 'light', 'dark'] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];
export type ResolvedTheme = 'light' | 'dark';

/** Clé et valeurs partagées avec public/theme-init.js, qui pose le thème avant le premier affichage. */
export const THEME_STORAGE_KEY = 'elzevir.theme';

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Toute valeur absente ou inconnue vaut « Système ». */
export function parseThemeChoice(raw: string | null): ThemeChoice {
  return raw === 'light' || raw === 'dark' ? raw : 'system';
}

export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): ResolvedTheme {
  if (choice === 'system') return prefersDark ? 'dark' : 'light';
  return choice;
}

let currentChoice: ThemeChoice = 'system';
const listeners = new Set<() => void>();

function applyTheme(): void {
  const theme = resolveTheme(currentChoice, window.matchMedia(DARK_QUERY).matches);
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const color = meta?.dataset[theme];
  if (meta && color) meta.content = color;
  applyManifest();
}

/**
 * Chrome (153 et suivants) peint la barre de navigation d'Android avec le `theme_color` du manifeste, pas avec la balise meta. Avec
 * « Système », le manifeste n'en donne pas : la barre suit alors le téléphone. L'application déjà installée est mise à jour par Chrome,
 * qui la reconnaît à son `id`. Les autres appareils gardent le manifeste d'origine.
 */
function applyManifest(): void {
  if (!/Android/.test(navigator.userAgent)) return;
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  const href = link?.dataset[currentChoice];
  // Réécrire la même adresse ferait relire le manifeste pour rien.
  if (link && href && href !== link.getAttribute('href')) link.setAttribute('href', href);
}

function updateChoice(choice: ThemeChoice): void {
  currentChoice = choice;
  applyTheme();
  listeners.forEach((listener) => listener());
}

/** À appeler une fois au démarrage : suit le système et les autres onglets en direct. */
export function startThemeSync(): void {
  try {
    currentChoice = parseThemeChoice(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    // localStorage indisponible
  }
  applyTheme();
  window.matchMedia(DARK_QUERY).addEventListener('change', () => updateChoice(currentChoice));
  window.addEventListener('storage', (event) => {
    // `key` vaut null quand tout le stockage est vidé.
    if (event.key === THEME_STORAGE_KEY || event.key === null) updateChoice(parseThemeChoice(event.newValue));
  });
}

/** Thème affiché, « Système » résolu. */
export function getResolvedTheme(): ResolvedTheme {
  return resolveTheme(currentChoice, window.matchMedia(DARK_QUERY).matches);
}

export function getThemeChoice(): ThemeChoice {
  return currentChoice;
}

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // localStorage indisponible : le choix vaut pour cette page seulement.
  }
  updateChoice(choice);
}

export function subscribeToThemeChoice(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
