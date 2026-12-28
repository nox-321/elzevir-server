import { useEffect, useRef, useState, type FocusEvent } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { CheckIcon } from './Icons';

export interface NoticeData {
  /** Change à chaque message, pour relancer la durée d'affichage. */
  key: number;
  kind: 'info' | 'error';
  message: string;
  onAction?: () => void;
  /** Libellé du bouton de `onAction` ; « Annuler » à défaut. */
  actionLabel?: string;
}

export type Notify = (kind: NoticeData['kind'], message: string, onAction?: () => void, actionLabel?: string) => void;

const VISIBLE_MS = 6000;

/** Barre d'information en bas de page. Elle s'efface après 6 s, sauf erreur, et attend tant qu'elle a le focus. */
export function Notice({ notice, onDismiss }: { notice: NoticeData | null; onDismiss: () => void }) {
  const t = useTranslate();
  const barRef = useRef<HTMLDivElement | null>(null);
  const [expired, setExpired] = useState(false);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const key = notice?.key;
  const kind = notice?.kind;

  useEffect(() => {
    setExpired(false);
    if (key === undefined || kind === 'error') return;
    const timer = window.setTimeout(() => {
      if (barRef.current?.contains(document.activeElement)) setExpired(true);
      else dismissRef.current();
    }, VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [key, kind]);

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    if (expired && !event.currentTarget.contains(event.relatedTarget)) onDismiss();
  }

  // Les deux zones restent dans la page : un lecteur d'écran n'annonce que ce qui change dans une zone déjà présente.
  return (
    <div className="notice" ref={barRef} onBlur={handleBlur}>
      <div role="status">
        {notice?.kind === 'info' && (
          <div className="notice-bar" key={notice.key}>
            <CheckIcon />
            <span className="notice-text">{notice.message}</span>
            {notice.onAction && (
              <button type="button" className="notice-btn" onClick={notice.onAction}>
                {notice.actionLabel ?? t('common.undo')}
              </button>
            )}
          </div>
        )}
      </div>
      <div role="alert">
        {notice?.kind === 'error' && (
          <div className="notice-bar" key={notice.key}>
            <span className="notice-text">{notice.message}</span>
            <button type="button" className="notice-btn" onClick={onDismiss}>
              {t('common.close')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
