import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useTranslate } from '../i18n/useTranslate';

interface ConfirmActionsProps {
  question?: string;
  /** Conséquence à connaître avant de confirmer. */
  detail?: string | undefined;
  confirmLabel: string;
  busyLabel: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Confirmation en ligne d'une action destructrice, à la place du bouton qui l'a demandée. Échap l'annule. */
export function ConfirmActions({ question, detail, confirmLabel, busyLabel, busy, onCancel, onConfirm }: ConfirmActionsProps) {
  const t = useTranslate();
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  // Le focus va sur « Annuler » : un double appui ne doit rien supprimer.
  useEffect(() => cancelRef.current?.focus(), []);

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !busy) onCancel();
  }

  return (
    <div className="confirm-actions" role="group" aria-label={question ?? confirmLabel} onKeyDown={handleKeyDown}>
      {question && <p>{question}</p>}
      {detail && <p className="confirm-detail">{detail}</p>}
      <button type="button" className="btn" ref={cancelRef} disabled={busy} onClick={onCancel}>
        {t('common.cancel')}
      </button>
      <button type="button" className="btn btn-danger-confirm" disabled={busy} onClick={onConfirm}>
        {busy ? busyLabel : confirmLabel}
      </button>
    </div>
  );
}
