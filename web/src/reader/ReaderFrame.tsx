import type { MouseEvent, ReactNode } from 'react';
import { BackIcon } from '../components/Icons';
import { useTranslate } from '../i18n/useTranslate';
import type { ReaderStatus } from './status';

interface ReaderStatusViewProps {
  status: ReaderStatus;
  detailPath: string;
  onRetry: () => void;
}

/** Ce qui remplace le livre tant qu'il n'est pas affiché. */
export function ReaderStatusView({ status, detailPath, onRetry }: ReaderStatusViewProps) {
  const t = useTranslate();
  if (status.kind === 'ready') return null;
  return (
    <div className="reader-status">
      {status.kind === 'loading' && (
        <p className="muted" role="status">
          {t('reader.opening')}
        </p>
      )}
      {status.kind === 'error' && (
        <>
          <p className="form-error" role="alert">
            {status.message}
          </p>
          <button type="button" className="btn" onClick={onRetry}>
            {t('common.retry')}
          </button>
        </>
      )}
      {status.kind === 'signed-out' && (
        <>
          <p role="alert">{t('reader.sessionExpired')}</p>
          <a className="btn btn-primary" href={detailPath}>
            {t('login.submit')}
          </a>
        </>
      )}
    </div>
  );
}

interface ReaderTopBarProps {
  title: string;
  detailPath: string;
  panelOpen?: boolean;
  /** Appelé avant de quitter la page. */
  onLeave?: () => void;
  children?: ReactNode;
}

export function ReaderTopBar({ title, detailPath, panelOpen = false, onLeave, children }: ReaderTopBarProps) {
  const t = useTranslate();

  /** Revient à l'écran d'où l'on vient s'il est dans l'application, sinon suit le lien vers la fiche. */
  function handleBack(event: MouseEvent) {
    onLeave?.();
    const fromApp = document.referrer !== '' && new URL(document.referrer).origin === window.location.origin;
    if (!fromApp || window.history.length <= 1 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    window.history.go(panelOpen ? -2 : -1);
  }

  return (
    <header className="reader-bar reader-bar--top">
      <a className="btn-plain" href={detailPath} aria-label={t('reader.leave')} onClick={handleBack}>
        <BackIcon size={24} />
      </a>
      <h1 className="reader-title">{title}</h1>
      {children}
    </header>
  );
}
