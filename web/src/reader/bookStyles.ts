import type { ResolvedTheme } from '../theme';

/** Mêmes valeurs que `--bg`, `--text` et `--accent` dans styles.css : les cadres du livre n'héritent pas des variables. */
const COLORS: Record<ResolvedTheme, { background: string; text: string; link: string }> = {
  light: { background: '#f4f5f8', text: '#161a23', link: '#3142c4' },
  dark: { background: '#0e1117', text: '#eceff6', link: '#a3b0ff' },
};

/** Feuille ajoutée à la fin de chaque page du livre. En sombre, les couleurs du livre cèdent la place au thème. */
export function bookStyles(theme: ResolvedTheme, fontSize: number): string {
  const { background, text, link } = COLORS[theme];
  const base = `
html { color-scheme: ${theme}; font-size: ${fontSize}% !important; color: ${text}; background: ${background} !important; }
body { font-size: 1rem !important; color: inherit; background: transparent !important; }
p, li, blockquote, dd { line-height: 1.55; }
pre { white-space: pre-wrap !important; }
a:any-link { color: ${link}; }
`;
  if (theme === 'light') return base;
  return `${base}
html, body { color: ${text} !important; }
body *:not(svg, svg *) { color: inherit !important; background-color: transparent !important; border-color: currentColor !important; }
body a:any-link, body a:any-link * { color: ${link} !important; }
`;
}
