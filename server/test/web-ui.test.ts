import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

/** `web/` n'a pas de vitest : ses modules purs et ses jetons sont vérifiés d'ici. */
const web = (path: string) => fileURLToPath(new URL(`../../web/${path}`, import.meta.url));
const read = (path: string) => readFileSync(web(path), 'utf8');
// Chemin calculé : `tsc` côté serveur ne suit pas l'import (le code web suppose le DOM).
const load = (path: string) => import(pathToFileURL(web(path)).href);

let routes: {
  parseRoute: (pathname: string, search: string) => unknown;
  libraryPath: (shelfId: number | null) => string;
};
let theme: {
  THEME_STORAGE_KEY: string;
  parseThemeChoice: (raw: string | null) => string;
  resolveTheme: (choice: string, prefersDark: boolean) => string;
};

beforeAll(async () => {
  routes = await load('src/routes.ts');
  theme = await load('src/theme.ts');
});

describe('routes du front', () => {
  it.each([
    ['/', '', { kind: 'library', shelfId: null }],
    ['/', '?shelf=3', { kind: 'library', shelfId: 3 }],
    ['/', '?shelf=abc', { kind: 'library', shelfId: null }],
    ['/', '?shelf=0', { kind: 'library', shelfId: null }],
    ['/shelves', '', { kind: 'shelves' }],
    ['/trash', '', { kind: 'trash' }],
    ['/corrections', '', { kind: 'corrections' }],
    ['/duplicates', '', { kind: 'duplicates' }],
    ['/settings', '', { kind: 'settings' }],
    ['/settings', '?open=pairing', { kind: 'settings', pairing: true }],
    ['/modules/book-provider', '', { kind: 'module', moduleId: 'book-provider' }],
    ['/modules/', '', { kind: 'library', shelfId: null }],
    ['/modules/..%2Fa', '', { kind: 'library', shelfId: null }],
    ['/books/12', '', { kind: 'book', bookId: 12 }],
    ['/books/0', '', { kind: 'library', shelfId: null }],
    ['/inconnu', '', { kind: 'library', shelfId: null }],
  ])('%s%s', (pathname, search, expected) => {
    expect(routes.parseRoute(pathname, search)).toEqual(expected);
  });

  it('reconstruit l’adresse de la bibliothèque', () => {
    expect(routes.libraryPath(null)).toBe('/');
    expect(routes.libraryPath(3)).toBe('/?shelf=3');
  });
});

describe('choix du thème', () => {
  it('vaut « Système » si la valeur est absente ou inconnue', () => {
    expect([null, 'bleu', 'light', 'dark'].map(theme.parseThemeChoice)).toEqual(['system', 'system', 'light', 'dark']);
  });

  it('fait primer le choix explicite sur le système', () => {
    expect(theme.resolveTheme('system', true)).toBe('dark');
    expect(theme.resolveTheme('system', false)).toBe('light');
    expect(theme.resolveTheme('light', true)).toBe('light');
    expect(theme.resolveTheme('dark', false)).toBe('dark');
  });

  it('partage la clé de stockage avec le script chargé avant le premier affichage', () => {
    expect(read('public/theme-init.js')).toContain(`'${theme.THEME_STORAGE_KEY}'`);
    const html = read('index.html');
    expect(html).toContain('<script src="/theme-init.js"></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  });
});

describe('jetons de couleur', () => {
  const SPEC = {
    light: { bg: '#F4F5F8', surface: '#FFFFFF', text: '#161A23', muted: '#505868', accent: '#3142C4', onAccent: '#FFFFFF' },
    dark: { bg: '#0E1117', surface: '#181D26', text: '#ECEFF6', muted: '#A9B1C3', accent: '#A3B0FF', onAccent: '#0E1117' },
  } as const;

  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (high + 0.05) / (low + 0.05);
  };

  it.each(Object.entries(SPEC))('thème %s : valeurs de la spec présentes et contraste AA', (name, t) => {
    const css = read('src/styles.css').toUpperCase();
    for (const value of Object.values(t)) expect(css).toContain(value);
    expect(read('index.html')).toContain(`data-${name}="${t.bg}"`);
    for (const background of [t.bg, t.surface]) {
      expect(contrast(t.text, background)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.muted, background)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(t.onAccent, t.accent)).toBeGreaterThanOrEqual(4.5);
  });
});
