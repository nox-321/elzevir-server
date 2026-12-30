import { useState } from 'react';
import { focusById } from '../focus';
import { useTranslate } from '../i18n/useTranslate';
import { isApple } from '../install/device';
import { device, hideBanner, useInstall } from '../install/install';
import { CloseIcon } from './Icons';
import { InstallButton } from './InstallButton';

/** Proposition d'installer l'application, en haut de la bibliothèque : voir `bannerFor`. */
export function InstallBanner({ guided }: { /** Le guide « Pour commencer » le propose déjà. */ guided: boolean }) {
  const t = useTranslate();
  const { banner } = useInstall();
  if (banner === null) return null;
  if (banner === 'open-safari') return <OpenInSafari />;
  if (guided) return null;
  const apple = isApple(device);
  return (
    <section className="install-banner" aria-labelledby="install-banner-title">
      <img src="/icon.svg" alt="" width={44} height={44} />
      <div className="install-banner-text">
        <h2 id="install-banner-title">{t(apple ? (device.system === 'ipad' ? 'install.onIpad' : 'install.onIphone') : 'install.title')}</h2>
        <p>{t(apple ? 'install.inThreeSteps' : 'install.why')}</p>
      </div>
      <InstallButton label={t(apple ? 'install.see' : 'install.install')} />
      <button
        type="button"
        className="btn-plain"
        aria-label={t('install.hide')}
        onClick={() => {
          hideBanner();
          focusById('library-title');
        }}
      >
        <CloseIcon size={18} />
      </button>
    </section>
  );
}

function OpenInSafari() {
  const t = useTranslate();
  const [copied, setCopied] = useState<boolean | null>(null);
  const address = window.location.origin;

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="card install-card" aria-labelledby="install-safari-title">
      <h2 id="install-safari-title">{t('install.safari.title')}</h2>
      <p>{t('install.safari.why')}</p>
      <button type="button" className="btn btn-primary install-wide" onClick={() => void copy()}>
        <span aria-live="polite">{t(copied ? 'copy.copied' : 'install.safari.copy')}</span>
      </button>
      {/* La vue web a refusé la copie : l'adresse se sélectionne à la main. */}
      {copied === false && <p className="install-address">{address}</p>}
    </section>
  );
}
