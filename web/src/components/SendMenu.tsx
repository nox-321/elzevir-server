import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { ListedBook } from '../api';
import { formatPendingSince, formatTargetReceived } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { deviceNames, isFirstServed, type SendChoice, type SendOptions } from '../sending';
import { CloseIcon, DeviceIcon, SendIcon } from './Icons';

const MIN_WIDTH = 340;
/** Écart avec le bouton, et marge gardée au bord de la fenêtre. */
const GAP = 6;
const MARGIN = 8;

interface SendMenuProps extends SendOptions {
  label: string;
  /** Bouton qui a ouvert le menu : le menu se place dessous (sur téléphone, en bas de l'écran). */
  anchorId: string;
  /** Livre dont montrer l'état sur chaque liseuse ; `null` pour plusieurs livres. */
  book: Pick<ListedBook, 'sync_enabled' | 'send_targets'> | null;
  /** Envoi à une liseuse, ou son annulation, depuis sa ligne. Les demandes se suivent, sans se perdre. */
  onDevice: (enabled: boolean, id: number) => void | Promise<void>;
  /** Envoi aux liseuses cochées ; `null` : toutes. */
  onSubmit: (choice: SendChoice) => void;
  /** Annulation de tout l'envoi ; absent s'il n'y a rien à annuler en bloc. */
  onCancelAll?: (() => void) | undefined;
  /** À l'appelant de fermer le menu et de rendre le focus au bouton. */
  onClose: () => void;
}

/** Liste des liseuses : cocher puis envoyer, ou agir sur une seule. */
export function SendMenu({ label, anchorId, devices, choice, book, onDevice, onSubmit, onCancelAll, onClose }: SendMenuProps) {
  const t = useTranslate();
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [checked, setChecked] = useState<readonly number[]>(() => choice ?? devices.map(({ id }) => id));
  const names = deviceNames(devices);
  // Une liseuse révoquée entre-temps ne compte plus.
  const chosen = devices.map(({ id }) => id).filter((id) => checked.includes(id));
  const allChecked = chosen.length === devices.length;
  const firstServed = book !== null && isFirstServed(book);

  const handlersRef = useRef({ onDevice, onSubmit });
  handlersRef.current = { onDevice, onSubmit };
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    function place() {
      const anchor = document.getElementById(anchorId)?.getBoundingClientRect();
      if (!dialog || !anchor) return;
      const { clientWidth, clientHeight } = document.documentElement;
      const width = Math.min(Math.max(anchor.width, MIN_WIDTH), clientWidth - 2 * MARGIN);
      dialog.style.setProperty('--send-width', `${width}px`);
      const height = dialog.offsetHeight;
      const below = anchor.bottom + GAP;
      const above = anchor.top - GAP - height;
      const top = below + height + MARGIN > clientHeight && above >= MARGIN ? above : below;
      dialog.style.setProperty('--send-top', `${Math.max(MARGIN, Math.min(top, clientHeight - height - MARGIN))}px`);
      dialog.style.setProperty('--send-left', `${Math.max(MARGIN, Math.min(anchor.left, clientWidth - width - MARGIN))}px`);
    }
    if (!dialog.open) dialog.showModal();
    place();
    dialog.querySelector('input')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place);
    };
  }, [anchorId]);

  /** Après une demande refusée, le menu s'est refermé sur l'erreur : la suite est abandonnée. */
  function enqueue(run: () => void | Promise<void>) {
    queueRef.current = queueRef.current.then(() => (mountedRef.current ? run() : undefined));
  }

  function toggle(id: number) {
    setChecked((current) => (current.includes(id) ? current.filter((other) => other !== id) : [...current, id]));
  }

  // Le menu est seul concerné par Échap, pas l'écran qu'il recouvre.
  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }

  function handleClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return;
    const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
    const inside = event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom;
    if (!inside) onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="send-menu"
      aria-label={label}
      onKeyDown={handleKeyDown}
      onClick={handleClick}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <div className="send-menu-head">
        <h2 id={headingId}>{t('send.to')}</h2>
        <button type="button" className="btn-text" onClick={() => setChecked(allChecked ? [] : devices.map(({ id }) => id))}>
          {t(allChecked ? 'send.uncheckAll' : 'send.checkAll')}
        </button>
      </div>

      {firstServed && (
        <p className="send-menu-note">
          <DeviceIcon size={18} />
          <span>{t('send.firstServed')}</span>
        </p>
      )}

      <ul aria-labelledby={headingId}>
        {devices.map(({ id }) => {
          const device = names.get(id) ?? '';
          const target = book?.send_targets.find((item) => item.id === id);
          const waiting = target?.pending ?? false;
          const received = target?.received_at ?? null;
          const action = t(waiting ? 'send.cancelFor' : received === null ? 'send.sendTo' : 'send.resendTo', { device });
          return (
            <li key={id}>
              <label>
                <input type="checkbox" checked={checked.includes(id)} onChange={() => toggle(id)} />
                <span className="send-menu-device">
                  <span className="send-menu-name">{device}</span>{' '}
                  {book && (
                    <span className={`send-menu-state${waiting ? ' send-menu-state--pending' : ''}`} aria-live="polite">
                      {waiting
                        ? formatPendingSince(target?.queued_at ?? null)
                        : received === null
                          ? t('send.never')
                          : formatTargetReceived(received)}
                    </span>
                  )}
                </span>
              </label>
              <button
                type="button"
                className="btn-icon"
                aria-label={action}
                title={action}
                onClick={() => enqueue(() => handlersRef.current.onDevice(!waiting, id))}
              >
                {waiting ? <CloseIcon size={20} /> : <SendIcon size={20} />}
              </button>
            </li>
          );
        })}
      </ul>

      <button
        type="button"
        className="btn btn-primary"
        disabled={chosen.length === 0}
        onClick={() => enqueue(() => handlersRef.current.onSubmit(allChecked ? null : chosen))}
      >
        {chosen.length === 0 ? t('send.none') : t('send.submit', { count: chosen.length })}
      </button>
      {onCancelAll && (
        <button type="button" className="btn" onClick={onCancelAll}>
          {t('device.cancel')}
        </button>
      )}
      {/* Au doigt, un lecteur d'écran n'atteint ni Échap ni le fond : ce bouton n'apparaît qu'avec le focus. */}
      <button type="button" className="btn send-menu-close" onClick={onClose}>
        {t('common.close')}
      </button>
    </dialog>
  );
}
