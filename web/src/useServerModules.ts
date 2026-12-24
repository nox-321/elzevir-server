import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, formatError, type ServerModule } from './api';

/**
 * Modules du serveur, lus pour un administrateur (`adminId`) seulement : le menu et les pages des modules en dépendent.
 * Relus à chaque écran et au retour sur l'onglet, un module pouvant s'arrêter sans que rien ne le signale ici.
 */
export function useServerModules(adminId: number | null, screen: string, onUnauthorized: () => void) {
  /** `null` : pas encore lus. Une relecture en échec garde les derniers connus. */
  const [modules, setKnown] = useState<ServerModule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestRef = useRef(0);

  /** Liste lue ailleurs : une lecture encore en cours est plus ancienne. */
  const setModules = useCallback((next: ServerModule[] | null) => {
    latestRef.current += 1;
    setKnown(next);
    setError(null);
  }, []);

  const reload = useCallback(async () => {
    const current = ++latestRef.current;
    try {
      const { modules: found } = await api.listModules();
      if (current === latestRef.current) setModules(found);
    } catch (err) {
      if (current !== latestRef.current) return;
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
  }, [setModules, onUnauthorized]);

  useEffect(() => setModules(null), [adminId, setModules]);

  useEffect(() => {
    if (adminId === null) return;
    void reload();
    function handleVisibility() {
      if (document.visibilityState === 'visible') void reload();
    }
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [adminId, screen, reload]);

  return { modules, error, reload, setModules };
}
