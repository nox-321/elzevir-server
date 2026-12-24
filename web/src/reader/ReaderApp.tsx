import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { BackIcon, ChevronIcon, CloseIcon, ListIcon, TextSizeIcon } from '../components/Icons';
import { focusById } from '../focus';
import { formatPercent } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { bookPath } from '../routes';
import { getResolvedTheme, subscribeToThemeChoice } from '../theme';
import { bookStyles } from './bookStyles';
import { commandForKey } from './position';
import { loadSettings, saveSettings, stepFontSize, type ReaderSettings } from './settings';
import { SettingsPanel } from './SettingsPanel';
import { TocPanel } from './TocPanel';
import { useReader } from './useReader';

type Panel = 'toc' | 'settings';

/** Le volet ouvert vit dans l'historique : le retour arrière le referme avant de quitter le livre. */
function currentPanel(): Panel | null {
  const state = window.history.state as { panel?: unknown } | null;
  return state?.panel === 'toc' || state?.panel === 'settings' ? state.panel : null;
}

export function ReaderApp({ bookId }: { bookId: number | null }) {
  const t = useTranslate();
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings);
  const [barsVisible, setBarsVisible] = useState(true);
  const [panel, setPanel] = useState<Panel | null>(currentPanel);
  const [externalLink, setExternalLink] = useState<string | null>(null);
  const theme = useSyncExternalStore(subscribeToThemeChoice, getResolvedTheme);
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const barsRef = useRef<HTMLDivElement | null>(null);

  const reader = useReader(bookId, {
    configure: (engine) => {
      engine.setFlow(settings.flow);
      engine.setStyles(bookStyles(theme, settings.fontSize));
    },
    onMoved: () => {
      setExternalLink(null);
      // Au clavier, les commandes ne disparaissent pas sous le focus.
      if (!barsRef.current?.contains(document.activeElement)) setBarsVisible(false);
    },
    onCenterTap: () => {
      if (panelRef.current) closePanel();
      else setBarsVisible((visible) => !visible);
    },
    onExternalLink: setExternalLink,
    onKeyDown: handleKeyDown,
  });
  const { engineRef, status, title, location, deviceStart } = reader;
  const ready = status.kind === 'ready';
  const fixedLayout = engineRef.current?.isFixedLayout ?? false;

  useEffect(() => {
    document.title = title ? `${title} — Elzevir` : t('page.reader');
  }, [title, t]);

  useEffect(() => {
    engineRef.current?.setStyles(bookStyles(theme, settings.fontSize));
  }, [engineRef, theme, settings.fontSize]);

  useEffect(() => {
    engineRef.current?.setFlow(settings.flow);
  }, [engineRef, settings.flow]);

  useEffect(() => {
    function handlePopState() {
      const closed = panelRef.current;
      const next = currentPanel();
      setPanel(next);
      if (closed && !next) focusById(`reader-${closed}`);
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const keyHandlerRef = useRef(handleKeyDown);
  keyHandlerRef.current = handleKeyDown;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  function updateSettings(patch: Partial<ReaderSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveSettings(next);
  }

  function togglePanel(next: Panel) {
    if (panelRef.current === next) {
      closePanel();
      return;
    }
    if (panelRef.current) window.history.replaceState({ panel: next }, '');
    else window.history.pushState({ panel: next }, '');
    setBarsVisible(true);
    setPanel(next);
  }

  function closePanel() {
    if (panelRef.current) window.history.back();
  }

  function handleKeyDown(event: KeyboardEvent) {
    const engine = engineRef.current;
    if (event.key === 'Tab') setBarsVisible(true);
    if (!engine || !ready) return;
    const target = event.target as Element | null;
    // `Element` du cadre et de la page diffèrent : on se fie au nom de la balise.
    const onControl = ['button', 'a', 'input', 'select'].includes(target?.localName ?? '');
    if (event.key === ' ' && onControl) return;
    const command = commandForKey(event);
    if (command === null) return;
    // Dans un volet, seules les commandes des volets restent actives.
    if (panelRef.current && !['escape', 'toc', 'settings', 'larger', 'smaller', 'flow'].includes(command)) return;
    event.preventDefault();
    switch (command) {
      case 'left':
      case 'right':
        engine.turn(command);
        break;
      case 'previous':
        engine.previous();
        break;
      case 'next':
        engine.next();
        break;
      case 'toc':
      case 'settings':
        togglePanel(command);
        break;
      case 'flow':
        if (!fixedLayout) updateSettings({ flow: settings.flow === 'scrolled' ? 'paginated' : 'scrolled' });
        break;
      case 'larger':
      case 'smaller':
        if (!fixedLayout) updateSettings({ fontSize: stepFontSize(settings.fontSize, command === 'larger' ? 1 : -1) });
        break;
      case 'escape':
        if (panelRef.current) closePanel();
        else if (externalLink) setExternalLink(null);
        else setBarsVisible((visible) => !visible);
    }
  }

  /** Revient à l'écran d'où l'on vient s'il est dans l'application, sinon suit le lien vers la fiche. */
  function handleBack(event: MouseEvent) {
    reader.flush();
    const fromApp = document.referrer !== '' && new URL(document.referrer).origin === window.location.origin;
    if (!fromApp || window.history.length <= 1 || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    window.history.go(panelRef.current ? -2 : -1);
  }

  const goToToc = useCallback(
    (href: string) => {
      if (panelRef.current) window.history.back();
      void engineRef.current?.goToHref(href);
    },
    [engineRef],
  );

  const detailPath = bookId === null ? '/' : bookPath(bookId);
  const chapter = location?.tocItem?.label.trim();
  const showBars = barsVisible || !ready;

  return (
    <div className="reader">
      <main className="reader-page" ref={reader.hostRef} aria-label={title || t('reader.book')} />

      {status.kind !== 'ready' && (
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
              <button type="button" className="btn" onClick={reader.retry}>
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
      )}

      <div ref={barsRef} hidden={!showBars}>
        <header className="reader-bar reader-bar--top">
          <a className="btn-plain" href={detailPath} aria-label={t('reader.leave')} onClick={handleBack}>
            <BackIcon size={24} />
          </a>
          <h1 className="reader-title">{title}</h1>
          {ready && (
            <>
              <button
                type="button"
                id="reader-toc"
                className="btn-plain"
                aria-label={t('reader.toc')}
                aria-expanded={panel === 'toc'}
                onClick={() => togglePanel('toc')}
              >
                <ListIcon size={24} />
              </button>
              <button
                type="button"
                id="reader-settings"
                className="btn-plain"
                aria-label={t('reader.settings')}
                aria-expanded={panel === 'settings'}
                onClick={() => togglePanel('settings')}
              >
                <TextSizeIcon size={24} />
              </button>
            </>
          )}
        </header>

        {ready && (
          <footer className="reader-bar reader-bar--bottom">
            <button type="button" className="btn-plain reader-previous" aria-label={t('reader.previousPage')} onClick={() => engineRef.current?.previous()}>
              <ChevronIcon size={24} />
            </button>
            <p className="reader-place">
              {chapter && <span className="reader-chapter">{chapter}</span>}
              <span>{location && formatPercent(location.percentage * 100)}</span>
            </p>
            <button type="button" className="btn-plain" aria-label={t('reader.nextPage')} onClick={() => engineRef.current?.next()}>
              <ChevronIcon size={24} />
            </button>
          </footer>
        )}
      </div>

      {ready && !showBars && settings.flow === 'paginated' && !fixedLayout && (
        <p className="reader-percent" aria-hidden="true">
          {location && formatPercent(location.percentage * 100)}
        </p>
      )}

      {ready && (deviceStart || externalLink || reader.saveError) && (
        <div className="reader-messages">
          {deviceStart && (
            <div className="reader-message" role="status">
              <p>
                {t('reader.resumed', { percent: formatPercent(deviceStart.percentage * 100), device: deviceStart.device })}
              </p>
              {deviceStart.web && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (deviceStart.web) void engineRef.current?.goToLocator(deviceStart.web);
                    reader.setDeviceStart(null);
                  }}
                >
                  {t('reader.backToWeb', { percent: formatPercent(deviceStart.web.percentage * 100) })}
                </button>
              )}
              <button type="button" className="btn-plain" aria-label={t('reader.closeMessage')} onClick={() => reader.setDeviceStart(null)}>
                <CloseIcon size={20} />
              </button>
            </div>
          )}
          {externalLink && (
            <div className="reader-message" role="status">
              <p>
                {t('reader.externalLink')} <span className="reader-url">{externalLink}</span>
              </p>
              <a className="btn" href={externalLink} target="_blank" rel="noopener noreferrer" onClick={() => setExternalLink(null)}>
                {t('reader.openLink')}
              </a>
              <button type="button" className="btn-plain" aria-label={t('reader.ignoreLink')} onClick={() => setExternalLink(null)}>
                <CloseIcon size={20} />
              </button>
            </div>
          )}
          {reader.saveError && (
            <p className="reader-message form-error" role="alert">
              {reader.saveError}
            </p>
          )}
        </div>
      )}

      {ready && panel === 'toc' && (
        <TocPanel items={engineRef.current?.toc ?? []} current={location?.tocItem ?? null} onSelect={goToToc} onClose={closePanel} />
      )}
      {ready && panel === 'settings' && (
        <SettingsPanel settings={settings} fixedLayout={fixedLayout} onChange={updateSettings} onClose={closePanel} />
      )}
    </div>
  );
}
