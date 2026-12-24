/** Posé à chaque navigation : l'entrée d'historique précédente appartient alors à l'application. */
export const IN_APP_STATE = { inApp: true };

export function isInApp(state: unknown): boolean {
  return typeof state === 'object' && state !== null && (state as Record<string, unknown>).inApp === true;
}

export type LibraryPanel = 'filters' | 'import';

/**
 * Ce qui recouvre la bibliothèque, rangé dans `history.state` : le retour arrière referme la couche du dessus et le
 * rechargement la conserve. Un volet s'ouvre toujours par-dessus la sélection, jamais dessous.
 */
export interface Layers {
  selecting: boolean;
  panel: LibraryPanel | null;
  /** Nombre d'entrées d'historique ajoutées depuis la bibliothèque nue. */
  depth: number;
}

export const NO_LAYERS: Layers = { selecting: false, panel: null, depth: 0 };

/** Lecture prudente de `history.state` : toute valeur inattendue vaut « aucune couche ». */
export function parseLayers(state: unknown): Layers {
  if (typeof state !== 'object' || state === null) return NO_LAYERS;
  const { selecting, panel, depth } = state as Record<string, unknown>;
  const layers: Layers = {
    selecting: selecting === true,
    panel: panel === 'filters' || panel === 'import' ? panel : null,
    depth: typeof depth === 'number' && Number.isInteger(depth) && depth > 0 ? depth : 0,
  };
  return layers.depth > 0 && (layers.selecting || layers.panel) ? layers : NO_LAYERS;
}
