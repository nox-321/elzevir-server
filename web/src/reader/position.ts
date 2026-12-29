import type { ReadingState, WebLocator } from '../api';
import type { DevicePosition } from './bookText';

export type ReadingStart =
  | { kind: 'beginning' }
  | { kind: 'locator'; locator: WebLocator; percentage: number }
  | { kind: 'device'; position: DevicePosition; percentage: number; device: string };

/** Reprise : là où en est la liseuse si elle est plus récente, sinon à la position exacte du lecteur web. */
export function chooseStart({ web, device }: ReadingState): ReadingStart {
  if (device && (!web || device.updated_at > web.updated_at)) {
    const { progress, text, percentage } = device;
    return { kind: 'device', position: { progress, text, percentage }, percentage, device: device.device };
  }
  return web ? { kind: 'locator', locator: web.locator, percentage: web.percentage } : { kind: 'beginning' };
}

/** Déplacements voulus par le lecteur ; `anchor` (nouvelle mise en page) n'en est pas un. */
export function isReaderMove(reason: string | null | undefined): boolean {
  return reason === 'page' || reason === 'snap' || reason === 'scroll' || reason === 'navigation';
}

/** Ramène une part à [0, 1] ; `0` si elle n'est pas calculable (livre vide). */
export function clampFraction(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** Zone de la page touchée, en part de la largeur : les bords tournent la page, le centre montre les commandes. */
export function tapZone(fraction: number): 'left' | 'center' | 'right' {
  if (fraction < 0.3) return 'left';
  return fraction > 0.7 ? 'right' : 'center';
}

export type ReaderCommand =
  | 'left' | 'right' | 'previous' | 'next' | 'toc' | 'settings' | 'flow' | 'larger' | 'smaller' | 'escape';

/** Raccourci clavier ; `null` : laisser faire le navigateur. En défilement, les flèches verticales lui reviennent. */
export function commandForKey(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): ReaderCommand | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  switch (event.key) {
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    case 'PageUp':
      return 'previous';
    case 'PageDown':
      return 'next';
    case ' ':
      return event.shiftKey ? 'previous' : 'next';
    case 'Escape':
      return 'escape';
    case '+':
    case '=':
      return 'larger';
    case '-':
      return 'smaller';
  }
  switch (event.key.toLowerCase()) {
    case 't':
      return 'toc';
    case 'r':
      return 'settings';
    case 'd':
      return 'flow';
    default:
      return null;
  }
}
