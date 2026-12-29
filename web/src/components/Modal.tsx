import { useId, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { CloseIcon } from './Icons';

interface ModalProps {
  title: string;
  /** À l'appelant de fermer la fenêtre et de rendre le focus au bouton qui l'a ouverte. */
  onClose: () => void;
  children: ReactNode;
}

/** Fenêtre au milieu de la page ; en bas de l'écran sur téléphone. Échap ou un appui à côté la ferme, elle seule. */
export function Modal({ title, onClose, children }: ModalProps) {
  const t = useTranslate();
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }

  function handlePress(event: MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return;
    const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
    const inside = event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom;
    if (!inside) onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      aria-labelledby={headingId}
      onKeyDown={handleKeyDown}
      onMouseDown={handlePress}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="modal-head">
        <h2 id={headingId}>{title}</h2>
        <button type="button" className="btn-plain" aria-label={t('common.close')} onClick={onClose}>
          <CloseIcon size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
