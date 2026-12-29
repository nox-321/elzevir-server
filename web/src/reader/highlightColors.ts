/** Couleurs de surlignage de KOReader, telles qu'il les affiche. */
const HEX: Record<string, string> = {
  red: '#ff3300', orange: '#ff8800', yellow: '#ffee33', green: '#00aa66', olive: '#88cc55', cyan: '#00ddee', blue: '#0066ff', purple: '#cc33ff', gray: '#808080',
};

/** Celles que l'on propose ici. */
export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'red', 'purple', 'orange'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

/** Une couleur inconnue, ou qu'un ancien module n'a pas envoyée, est montrée en jaune. */
export const highlightHex = (color: string | null): string => HEX[color ?? ''] ?? HEX['yellow']!;
