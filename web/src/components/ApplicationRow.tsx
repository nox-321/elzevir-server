import type { MouseEvent } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { useInstall } from '../install/install';
import { APPLICATION_PATH } from '../routes';
import { ChevronIcon } from './Icons';

/** Accès, dans les réglages, à l'installation sur cet appareil. */
export function ApplicationRow({ onNavigate }: { onNavigate: (path: string) => void }) {
  const t = useTranslate();
  const { isInstalled } = useInstall();

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(APPLICATION_PATH);
  }

  return (
    <div className="settings-row">
      <a className="settings-row-btn" href={APPLICATION_PATH} onClick={handleClick}>
        <span className="settings-row-text">
          <span className="settings-row-title">{t('application.title')}</span>
          <span className="settings-row-hint">{t(isInstalled ? 'application.installed' : 'application.installHere')}</span>
        </span>
        <ChevronIcon className="corrections-chevron" />
      </a>
    </div>
  );
}
