import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronIcon } from './Icons';

interface SettingsRowProps {
  title: ReactNode;
  status?: ReactNode;
  hint: string;
  /** Dépliée dès l'arrivée sur la page, qui défile jusqu'à elle. */
  startOpen?: boolean;
  children: ReactNode;
}

/** Ligne dépliable dans la page ; `status` s'affiche entre le titre et `hint`. Le contenu reste monté : replier ne perd ni la saisie ni une clé affichée une seule fois. */
export function SettingsRow({ title, status, hint, startOpen = false, children }: SettingsRowProps) {
  const panelId = useId();
  const [open, setOpen] = useState(startOpen);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!startOpen) return;
    buttonRef.current?.focus({ preventScroll: true });
    buttonRef.current?.scrollIntoView({ block: 'start' });
  }, [startOpen]);
  return (
    <div className="settings-row">
      <h3>
        <button
          type="button"
          ref={buttonRef}
          className="settings-row-btn"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((prev) => !prev)}
        >
          <span className="settings-row-text">
            <span className="settings-row-title">{title}</span>
            {status}
            <span className="settings-row-hint">{hint}</span>
          </span>
          <ChevronIcon className="settings-chevron" />
        </button>
      </h3>
      <div id={panelId} className="settings-panel" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
