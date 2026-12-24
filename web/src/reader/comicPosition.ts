import type { ComicState } from '../api';

/** KOReader arrondit ses pourcentages à quatre décimales. */
const PERCENTAGE_STEP = 0.0001;

export function clampPage(page: number, count: number): number {
  return Math.min(count, Math.max(1, Math.round(page)));
}

/**
 * Page où en est la liseuse. Son numéro est le bon si elle compte autant de pages ; sinon (images qu'elle seule voit, ou ne
 * voit pas), son pourcentage le remplace.
 */
export function pageOnDevice({ page, percentage }: { page: number | null; percentage: number }, count: number): number {
  const sameCount = page !== null && Math.abs(page / count - percentage) <= PERCENTAGE_STEP;
  return clampPage(sameCount ? page : percentage * count, count);
}

export interface ComicStart {
  page: number;
  /** Position prise sur une liseuse, avec la page du lecteur web où l'on peut revenir. */
  device: { name: string; webPage: number | null } | null;
}

/** Reprise à la position la plus récente ; à date égale, celle du lecteur web. */
export function chooseComicStart({ web, device }: ComicState, count: number): ComicStart {
  const webPage = web ? clampPage(web.locator.page, count) : null;
  if (!device || (web && web.updated_at >= device.updated_at)) return { page: webPage ?? 1, device: null };
  const page = pageOnDevice(device, count);
  return { page, device: page === webPage ? null : { name: device.device, webPage } };
}

export type ComicCommand =
  | 'left' | 'right' | 'up' | 'down' | 'previous' | 'next' | 'back' | 'forward' | 'first' | 'last' | 'settings' | 'fit' | 'escape';

/** Raccourci clavier ; `back` et `forward` font défiler la page avant d'en changer. `null` : laisser faire le navigateur. */
export function comicCommandForKey(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): ComicCommand | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  switch (event.key) {
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    case 'ArrowUp':
      return 'up';
    case 'ArrowDown':
      return 'down';
    case 'PageUp':
      return 'previous';
    case 'PageDown':
      return 'next';
    case ' ':
      return event.shiftKey ? 'back' : 'forward';
    case 'Home':
      return 'first';
    case 'End':
      return 'last';
    case 'Escape':
      return 'escape';
  }
  switch (event.key.toLowerCase()) {
    case 'r':
      return 'settings';
    case 'd':
      return 'fit';
    default:
      return null;
  }
}

/** Longueur minimale d'un balayage, en pixels. */
const MIN_SWIPE = 50;

/**
 * Bord vers lequel un balayage tourne la page : le doigt qui part vers la gauche découvre ce qui est à droite. `null` si le
 * geste est trop court ou plutôt vertical.
 */
export function swipeSide(dx: number, dy: number): 'left' | 'right' | null {
  if (Math.abs(dx) < MIN_SWIPE || Math.abs(dx) < 2 * Math.abs(dy)) return null;
  return dx < 0 ? 'right' : 'left';
}
