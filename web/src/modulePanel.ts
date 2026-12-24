/** Message par lequel un panneau signale qu'il a changé la bibliothèque. */
const RELOAD_MESSAGE = 'elzevir:reload';

/** Adresse du panneau d'un module. La barre finale compte : ses adresses relatives en dépendent. */
export function modulePanelUrl(id: string, language: string, theme: 'light' | 'dark'): string {
  return `/api/modules/${encodeURIComponent(id)}/panel/?${new URLSearchParams({ lang: language, theme }).toString()}`;
}

/** Un panneau ne répond que si son module est démarré. */
export function canOpenPanel({ ui, state }: { ui: { title: string } | null; state: string }): boolean {
  return ui !== null && state === 'running';
}

/** Vrai pour une demande de rechargement envoyée par `frame`, le cadre du panneau, depuis cette même origine. */
export function isReloadRequest(event: Pick<MessageEvent, 'origin' | 'source' | 'data'>, origin: string, frame: unknown): boolean {
  if (event.origin !== origin || !frame || event.source !== frame) return false;
  return (event.data as { type?: unknown } | null | undefined)?.type === RELOAD_MESSAGE;
}
