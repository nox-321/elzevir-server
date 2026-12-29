import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { BookDetail } from '../api';
import { ChevronIcon, CloseIcon, ListIcon, QuoteIcon, TextSizeIcon } from '../components/Icons';
import { formatPercent } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { bookPath } from '../routes';
import { getResolvedTheme, subscribeToThemeChoice } from '../theme';
import { bookStyles } from './bookStyles';
import { HighlightDialog } from './HighlightDialog';
import { HighlightsPanel } from './HighlightsPanel';
import { commandForKey } from './position';
import { ReaderStatusView, ReaderTopBar } from './ReaderFrame';
import { loadSettings, saveSettings, stepFontSize, type ReaderSettings } from './settings';
import { SelectionTools } from './SelectionTools';
import { SettingsPanel } from './SettingsPanel';
import { TocPanel } from './TocPanel';
import { useHighlights } from './useHighlights';
import { useKeyDown, useReaderPanel } from './useReaderPanel';
import { useReader } from './useReader';

/** Lecteur d'EPUB. */
export function ReaderApp({ book }: { book: Pick<BookDetail, 'id' | 'title'> }) {
  const { id: bookId, title } = book;
  const t = useTranslate();
  const [settings, setSettings] = useState<ReaderSettings>(loadSettings);
  const [barsVisible, setBarsVisible] = useState(true);
  const [selecting, setSelecting] = useState(false);
  /** Surlignage ouvert pour en changer la note ou la couleur. */
  const [openHighlight, setOpenHighlight] = useState<string | null>(null);
  const [externalLink, setExternalLink] = useState<string | null>(null);
  const theme = useSyncExternalStore(subscribeToThemeChoice, getResolvedTheme);
  const { panel, panelRef, togglePanel, closePanel } = useReaderPanel(() => setBarsVisible(true));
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
    onSelection: setSelecting,
    onHighlight: setOpenHighlight,
  });
  const { engineRef, status, location, deviceStart } = reader;
  const ready = status.kind === 'ready';
  const fixedLayout = engineRef.current?.isFixedLayout ?? false;

  useEffect(() => {
    engineRef.current?.setStyles(bookStyles(theme, settings.fontSize));
  }, [engineRef, theme, settings.fontSize]);

  useEffect(() => {
    engineRef.current?.setFlow(settings.flow);
  }, [engineRef, settings.flow]);

  const highlights = useHighlights(bookId, ready && !fixedLayout);
  useEffect(() => {
    if (ready) engineRef.current?.setHighlights(highlights.items, theme);
  }, [engineRef, ready, highlights.items, theme]);
  const opened = highlights.items.find(({ id }) => id === openHighlight);

  useKeyDown(handleKeyDown);

  async function highlightSelection(color: string, withNote: boolean) {
    const passage = await engineRef.current?.selectedPassage();
    if (!passage) return;
    const added = await highlights.add({ ...passage, note: null, color });
    if (!added) return;
    engineRef.current?.clearSelection();
    if (withNote) setOpenHighlight(added.id);
  }

  function updateSettings(patch: Partial<ReaderSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveSettings(next);
  }

  function handleKeyDown(event: KeyboardEvent) {
    const engine = engineRef.current;
    if (event.key === 'Tab') setBarsVisible(true);
    if (!engine || !ready || opened) return;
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
        else if (selecting) engine.clearSelection();
        else if (externalLink) setExternalLink(null);
        else setBarsVisible((visible) => !visible);
    }
  }

  const goToToc = useCallback(
    (href: string) => {
      if (panelRef.current) window.history.back();
      void engineRef.current?.goToHref(href);
    },
    [engineRef, panelRef],
  );

  const chapter = location?.tocItem?.label.trim();
  const showBars = barsVisible || !ready;

  return (
    <div className="reader">
      <main className="reader-page" ref={reader.hostRef} aria-label={title} />

      <ReaderStatusView status={status} detailPath={bookPath(bookId)} onRetry={reader.retry} />

      <div ref={barsRef} hidden={!showBars}>
        <ReaderTopBar title={title} detailPath={bookPath(bookId)} panelOpen={panel !== null} onLeave={reader.flush}>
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
              {!fixedLayout && (
                <button
                  type="button"
                  id="reader-highlights"
                  className="btn-plain"
                  aria-label={t('highlights.title')}
                  aria-expanded={panel === 'highlights'}
                  onClick={() => togglePanel('highlights')}
                >
                  <QuoteIcon size={24} />
                </button>
              )}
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
        </ReaderTopBar>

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

      {ready && (selecting || highlights.error || deviceStart || externalLink || reader.saveError) && (
        <div className="reader-messages">
          {highlights.error && (
            <div className="reader-message form-error" role="alert">
              <p>{highlights.error}</p>
              <button type="button" className="btn-plain" aria-label={t('reader.closeMessage')} onClick={highlights.dismissError}>
                <CloseIcon size={20} />
              </button>
            </div>
          )}
          {selecting && <SelectionTools busy={highlights.busy} onHighlight={(color, withNote) => void highlightSelection(color, withNote)} />}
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
      {ready && panel === 'highlights' && (
        <HighlightsPanel
          items={highlights.items}
          onSelect={(item) => {
            if (panelRef.current) window.history.back();
            void engineRef.current?.goToHighlight(item).then((found) => !found && highlights.report(t('reader.highlightNotFound')));
          }}
          onEdit={setOpenHighlight}
          onClose={closePanel}
        />
      )}
      {opened && (
        <HighlightDialog
          key={opened.id}
          item={opened}
          busy={highlights.busy}
          error={highlights.error}
          onSave={async (values) => {
            if (await highlights.update(opened.id, values)) setOpenHighlight(null);
          }}
          onDelete={async () => {
            if (await highlights.remove(opened.id)) setOpenHighlight(null);
          }}
          onClose={() => setOpenHighlight(null)}
        />
      )}
      {ready && panel === 'settings' && (
        <SettingsPanel settings={settings} fixedLayout={fixedLayout} onChange={updateSettings} onClose={closePanel} />
      )}
    </div>
  );
}
