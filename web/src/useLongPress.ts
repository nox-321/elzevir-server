import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

export const LONG_PRESS_MS = 500;
/** Au-delà de ce déplacement (px), le geste est un défilement ou un glissement. */
const MOVE_TOLERANCE = 10;

let released: Promise<void> = Promise.resolve();

function trackRelease(): void {
  released = new Promise((resolve) => {
    function done() {
      window.removeEventListener('pointerup', done, true);
      window.removeEventListener('pointercancel', done, true);
      // Laisse passer les événements tactiles et le clic qui suivent.
      window.setTimeout(resolve, 50);
    }
    window.addEventListener('pointerup', done, true);
    window.addEventListener('pointercancel', done, true);
  });
}

/**
 * Résolue une fois le doigt levé après un appui long. À attendre avant de retirer de la page l'élément pressé :
 * sinon Chromium ne voit pas la fin du geste et ignore l'appui suivant.
 */
export function afterLongPressRelease(): Promise<void> {
  return released;
}

/**
 * Appui long au doigt, au stylet ou à la souris. Le clic qui suit un appui long est avalé ; l'appui court et le clavier
 * gardent leur `onClick`. `contextMenu` : « never » neutralise le menu du navigateur, « mouse » ne le laisse qu'au clic
 * droit (sinon Android ouvre celui de l'image pendant l'appui).
 */
export function useLongPress(onLongPress: (() => void) | null, contextMenu: 'never' | 'mouse') {
  const callbackRef = useRef(onLongPress);
  callbackRef.current = onLongPress;
  const timerRef = useRef<number | null>(null);
  const originRef = useRef({ x: 0, y: 0 });
  const pointerTypeRef = useRef('mouse');
  const firedRef = useRef(false);

  function cancel() {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }

  useEffect(() => cancel, []);

  return {
    onPointerDown(event: PointerEvent) {
      cancel();
      firedRef.current = false;
      pointerTypeRef.current = event.pointerType;
      if (!event.isPrimary || event.button !== 0 || !callbackRef.current) return;
      originRef.current = { x: event.clientX, y: event.clientY };
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        firedRef.current = true;
        trackRelease();
        callbackRef.current?.();
      }, LONG_PRESS_MS);
    },
    onPointerMove(event: PointerEvent) {
      const { x, y } = originRef.current;
      if (Math.hypot(event.clientX - x, event.clientY - y) > MOVE_TOLERANCE) cancel();
    },
    onPointerUp: cancel,
    // Envoyé par le navigateur dès qu'il prend le geste pour un défilement.
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture(event: MouseEvent) {
      const swallow = firedRef.current && event.detail > 0;
      firedRef.current = false;
      if (!swallow) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu(event: MouseEvent) {
      if (contextMenu === 'never' || pointerTypeRef.current !== 'mouse') event.preventDefault();
    },
  };
}
