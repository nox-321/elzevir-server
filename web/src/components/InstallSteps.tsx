import type { ReactNode } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { device, isStandalone } from '../install/install';
import { isApple } from '../install/device';
import { AddToHomeIcon, ArrowDownIcon, IosShareIcon } from './Icons';
import { Modal } from './Modal';

/** Texte dont les passages `<b>…</b>` sont des boutons à toucher ; `icon` suit le dernier. */
function Step({ text, icon, note }: { text: string; icon?: ReactNode; note?: string }) {
  const parts = text.split(/<b>(.*?)<\/b>/);
  return (
    <li>
      <span>
        {parts.map((part, index) =>
          index % 2 === 1 ? (
            <strong key={index} className="install-key">
              {part}
              {index === parts.length - 2 && icon}
            </strong>
          ) : (
            part
          ),
        )}
        {note && <small>{note}</small>}
      </span>
    </li>
  );
}

/** Mode d'emploi, quand le navigateur n'a pas de bouton d'installation. */
export function InstallSteps({ onClose }: { onClose: () => void }) {
  const t = useTranslate();
  const { shareButton } = device;
  return (
    <Modal title={t('install.title')} onClose={onClose}>
      {isApple(device) ? (
        <>
          <ol className="install-steps">
            <Step text={t('install.ios.share')} icon={<IosShareIcon />} note={t('install.ios.shareHidden')} />
            <Step text={t('install.ios.home')} icon={<AddToHomeIcon />} />
            <Step text={t('install.ios.add')} />
          </ol>
          {shareButton && !isStandalone && <ArrowDownIcon size={32} className={`install-arrow install-arrow--${shareButton}`} />}
        </>
      ) : (
        <>
          <p className="muted">{t('install.fromMenu')}</p>
          <ol className="install-steps">
            <Step text={t('install.menu.open')} />
            <Step text={t('install.menu.choose')} />
            <Step text={t('install.menu.confirm')} />
          </ol>
          <button type="button" className="btn btn-primary install-wide" onClick={onClose}>
            {t('install.understood')}
          </button>
        </>
      )}
    </Modal>
  );
}
