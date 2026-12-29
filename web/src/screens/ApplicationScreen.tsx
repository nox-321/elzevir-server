import { useSyncExternalStore } from 'react';
import { BackIcon, CheckIcon } from '../components/Icons';
import { InstallButton } from '../components/InstallButton';
import { formatFileSize } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { device, useInstall } from '../install/install';
import { getOffline, subscribeToOffline } from '../offline/books';
import { OFFLINE_PATH } from '../routes';

interface ApplicationScreenProps {
  version: string | null;
  onBack: () => void;
  onNavigate: (path: string) => void;
}

/** Réglages → Application : installation sur cet appareil, et place prise par les livres hors ligne. */
export function ApplicationScreen({ version, onBack, onNavigate }: ApplicationScreenProps) {
  const t = useTranslate();
  const { isInstalled, canPrompt } = useInstall();
  const { books } = useSyncExternalStore(subscribeToOffline, getOffline);
  const isMobile = device.system !== 'other';
  const canInstall = window.isSecureContext && !device.isEmbedded && (isMobile || canPrompt);
  const size = books.reduce((total, book) => total + book.size, 0);
  return (
    <div className="application">
      <header className="edit-head">
        <button type="button" className="btn-plain" aria-label={t('common.back')} onClick={onBack}>
          <BackIcon size={24} />
        </button>
        <h1>{t('application.title')}</h1>
      </header>

      {isInstalled ? (
        <section className="card install-card">
          <h2 className="install-done">
            <CheckIcon size={20} />
            {t('application.installed')}
          </h2>
          {version && <p>{t('application.version', { version })}</p>}
        </section>
      ) : (
        <section className="card install-card">
          <h2>{t('application.installHere')}</h2>
          <p>{t('application.why')}</p>
          {canInstall ? (
            <InstallButton label={t('install.install')} className="install-wide" />
          ) : (
            <p className="muted">{t(!window.isSecureContext ? 'application.needsHttps' : device.isEmbedded ? 'application.embedded' : 'application.onPhone')}</p>
          )}
        </section>
      )}

      <section className="card install-card">
        <h2>{t('application.offline')}</h2>
        <p>{books.length === 0 ? t('offline.none') : t('application.kept', { count: books.length, size: formatFileSize(size) })}</p>
        {books.length > 0 && (
          <a
            className="application-manage"
            href={OFFLINE_PATH}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onNavigate(OFFLINE_PATH);
            }}
          >
            {t('application.manage')}
          </a>
        )}
      </section>
    </div>
  );
}
