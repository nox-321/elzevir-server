import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { ServerModule } from '../api';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { canOpenPanel, isReloadRequest, modulePanelUrl } from '../modulePanel';
import { getResolvedTheme, subscribeToThemeChoice } from '../theme';

/** Panneau d'un module, sous sa ligne : un bouton le déplie. `<bdi>` : le titre vient du module. */
export function ModulePanel({ module, onReload }: { module: ServerModule; onReload: () => void }) {
  const t = useTranslate();
  const frameId = useId();
  const [open, setOpen] = useState(false);
  const available = canOpenPanel(module);
  // Un module redémarré ne rouvre pas son panneau de lui-même.
  useEffect(() => {
    if (!available) setOpen(false);
  }, [available]);

  if (!module.ui) return null;
  const { title } = module.ui;
  return (
    <div className="module-panel">
      <div className="module-panel-head">
        <span className="settings-row-text">
          <bdi>{title}</bdi>
          {!available && <span className="settings-row-hint">{t('modules.panelUnavailable')}</span>}
        </span>
        {available && (
          <button
            type="button"
            className="btn"
            aria-expanded={open}
            aria-controls={frameId}
            aria-label={t(open ? 'modules.panelCloseLabel' : 'modules.panelOpenLabel', { title })}
            onClick={() => setOpen((prev) => !prev)}
          >
            {t(open ? 'modules.panelClose' : 'modules.panelOpen')}
          </button>
        )}
      </div>
      <div id={frameId} hidden={!open}>
        {available && open && <ModulePanelFrame id={module.id} title={title} onReload={onReload} />}
      </div>
    </div>
  );
}

interface ModulePanelFrameProps {
  id: string;
  title: string;
  /** Le panneau remplit la page au lieu de tenir dans les réglages. */
  fullPage?: boolean;
  onReload: () => void;
}

export function ModulePanelFrame({ id, title, fullPage = false, onReload }: ModulePanelFrameProps) {
  const language = useLanguage();
  const theme = useSyncExternalStore(subscribeToThemeChoice, getResolvedTheme);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (isReloadRequest(event, window.location.origin, frameRef.current?.contentWindow)) onReload();
    }
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onReload]);

  const url = modulePanelUrl(id, language, theme);
  return (
    <iframe
      // Un nouveau cadre plutôt qu'une nouvelle adresse, qui ajouterait une étape au bouton « Précédent ».
      key={url}
      ref={frameRef}
      className={fullPage ? 'module-page-frame' : 'module-panel-frame'}
      src={url}
      title={title}
      sandbox="allow-scripts allow-same-origin allow-forms"
      referrerPolicy="no-referrer"
      loading="lazy"
    />
  );
}
