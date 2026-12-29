import { useRef, useState } from 'react';
import { promptInstall } from '../install/install';
import { InstallSteps } from './InstallSteps';

/** Ouvre la fenêtre d'installation du navigateur, ou le mode d'emploi s'il n'en a pas. */
export function InstallButton({ label, className = '' }: { label: string; className?: string }) {
  const [showSteps, setShowSteps] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  return (
    <>
      <button ref={buttonRef} type="button" className={`btn btn-primary ${className}`} onClick={() => void promptInstall().then((prompted) => setShowSteps(!prompted))}>
        {label}
      </button>
      {showSteps && (
        <InstallSteps
          onClose={() => {
            setShowSteps(false);
            // Une fois la fenêtre retirée : tant qu'elle est là, le reste de la page n'accepte pas le focus.
            window.requestAnimationFrame(() => buttonRef.current?.focus());
          }}
        />
      )}
    </>
  );
}
