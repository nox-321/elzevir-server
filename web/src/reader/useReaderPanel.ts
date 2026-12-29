import { useEffect, useRef, useState } from 'react';
import { focusById } from '../focus';

export type Panel = 'toc' | 'settings' | 'highlights';
const PANELS: readonly unknown[] = ['toc', 'settings', 'highlights'];

/** Le volet ouvert vit dans l'historique : le retour arrière le referme avant de quitter le livre. */
function currentPanel(): Panel | null {
  const state = window.history.state as { panel?: unknown } | null;
  return PANELS.includes(state?.panel) ? (state?.panel as Panel) : null;
}

export function useReaderPanel(onOpen: () => void) {
  const [panel, setPanel] = useState<Panel | null>(currentPanel);
  const panelRef = useRef(panel);
  panelRef.current = panel;

  useEffect(() => {
    function handlePopState() {
      const closed = panelRef.current;
      const next = currentPanel();
      setPanel(next);
      if (closed && !next) focusById(`reader-${closed}`);
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  function closePanel() {
    if (panelRef.current) window.history.back();
  }

  function togglePanel(next: Panel) {
    if (panelRef.current === next) {
      closePanel();
      return;
    }
    if (panelRef.current) window.history.replaceState({ panel: next }, '');
    else window.history.pushState({ panel: next }, '');
    onOpen();
    setPanel(next);
  }

  return { panel, panelRef, togglePanel, closePanel };
}

/** Raccourcis clavier de toute la page. */
export function useKeyDown(handler: (event: KeyboardEvent) => void): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handlerRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
