import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type TouchEvent } from 'react';
import { api, type BookDetail, type ComicLocator } from '../api';
import { ChevronIcon, CloseIcon, SettingsIcon } from '../components/Icons';
import { useTranslate } from '../i18n/useTranslate';
import { pendingPosition } from '../offline/books';
import { withPending } from '../offline/positions';
import { bookPath } from '../routes';
import { chooseComicStart, clampPage, comicCommandForKey, swipeSide, type ComicStart } from './comicPosition';
import { loadComicSettings, saveComicSettings, withDirection, type ComicSettings } from './comicSettings';
import { ComicSettingsPanel } from './ComicSettingsPanel';
import { tapZone } from './position';
import { ReaderStatusView, ReaderTopBar } from './ReaderFrame';
import { statusOfError, type ReaderStatus } from './status';
import { useComicPage } from './useComicPage';
import { useProgressSaver } from './useProgressSaver';
import { useKeyDown, useReaderPanel } from './useReaderPanel';

type Comic = Pick<BookDetail, 'id' | 'title' | 'reading_direction'>;

/** Lecteur de bandes dessinées : cherche où reprendre, puis affiche une page à la fois. */
export function ComicReader({ book }: { book: Comic }) {
  const [opened, setOpened] = useState<{ count: number; start: ComicStart } | null>(null);
  const [status, setStatus] = useState<ReaderStatus>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setStatus({ kind: 'loading' });
    Promise.all([api.comicPageCount(book.id), api.comicState(book.id)]).then(
      ([count, state]) => {
        if (current) setOpened({ count, start: chooseComicStart(withPending(state, pendingPosition(book.id)), count) });
      },
      (error: unknown) => {
        if (current) setStatus(statusOfError(error));
      },
    );
    return () => {
      current = false;
    };
  }, [book.id, attempt]);

  if (opened) return <ComicPages book={book} count={opened.count} start={opened.start} />;
  const detailPath = bookPath(book.id);
  return (
    <div className="reader">
      <ReaderStatusView status={status} detailPath={detailPath} onRetry={() => setAttempt((value) => value + 1)} />
      <ReaderTopBar title={book.title} detailPath={detailPath} />
    </div>
  );
}

const landscape = window.matchMedia('(orientation: landscape)');

function subscribeToOrientation(listener: () => void): () => void {
  landscape.addEventListener('change', listener);
  return () => landscape.removeEventListener('change', listener);
}

/** Attente après le dernier mouvement du curseur, avant de charger la page qu'il désigne. */
const SLIDER_DELAY = 200;

/** Part de l'écran parcourue par la barre d'espace. */
const SCROLL_STEP = 0.85;

interface ComicPagesProps {
  book: Comic;
  count: number;
  start: ComicStart;
}

function ComicPages({ book, count, start }: ComicPagesProps) {
  const t = useTranslate();
  const [page, setPage] = useState(start.page);
  const [deviceStart, setDeviceStart] = useState(start.device);
  const [settings, setSettings] = useState<ComicSettings>(loadComicSettings);
  const [barsVisible, setBarsVisible] = useState(true);
  /** Page désignée par le curseur, pas encore affichée. */
  const [target, setTarget] = useState<number | null>(null);
  const isLandscape = useSyncExternalStore(subscribeToOrientation, () => landscape.matches);
  const { panel, panelRef, togglePanel, closePanel } = useReaderPanel(() => setBarsVisible(true));
  const { save, flush, saveError } = useProgressSaver<{ locator: ComicLocator }>(book.id);
  const { state, retry } = useComicPage(book.id, page, count);
  const viewRef = useRef<HTMLElement | null>(null);
  const barsRef = useRef<HTMLDivElement | null>(null);
  const touchRef = useRef<{ x: number; y: number; canPan: Record<'left' | 'right', boolean> } | null>(null);

  const fit = settings.fit ?? (isLandscape ? 'height' : 'width');
  const direction = settings.directions.find(([id]) => id === book.id)?.[1] ?? book.reading_direction ?? 'ltr';
  const isRtl = direction === 'rtl';
  const detailPath = bookPath(book.id);

  useKeyDown(handleKeyDown);

  useEffect(() => {
    if (target === null) return;
    const timer = setTimeout(() => goTo(target), SLIDER_DELAY);
    return () => clearTimeout(timer);
  }, [target]);

  function updateSettings(next: ComicSettings) {
    setSettings(next);
    saveComicSettings(next);
  }

  function goTo(wanted: number) {
    setTarget(null);
    const next = clampPage(wanted, count);
    if (next === page) {
      // Au bout du livre, les commandes réapparaissent : on peut en sortir.
      if (wanted !== page) setBarsVisible(true);
      return;
    }
    setPage(next);
    setDeviceStart(null);
    save({ locator: { page: next, pages: count } });
    // Au clavier, les commandes ne disparaissent pas sous le focus.
    if (!barsRef.current?.contains(document.activeElement)) setBarsVisible(false);
  }

  /** Bord gauche ou droit de l'écran : l'effet dépend du sens de lecture. */
  function turn(side: 'left' | 'right') {
    goTo((side === 'right') === isRtl ? page - 1 : page + 1);
  }

  /** Fait défiler la page, ou en change si elle est au bout. */
  function scrollOrTurn(sign: 1 | -1) {
    const view = viewRef.current;
    if (!view) return;
    const rest = sign === 1 ? view.scrollHeight - view.clientHeight - view.scrollTop : view.scrollTop;
    if (rest > 2) view.scrollBy({ top: sign * view.clientHeight * SCROLL_STEP });
    else goTo(page + sign);
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Tab') setBarsVisible(true);
    const control = (event.target as Element | null)?.localName ?? '';
    if (event.key === ' ' && ['button', 'a', 'input'].includes(control)) return;
    const command = comicCommandForKey(event);
    if (command === null) return;
    // Les flèches, Début et Fin déplacent le curseur quand il a le focus.
    if (control === 'input' && !['escape', 'settings', 'fit'].includes(command)) return;
    if (panelRef.current && !['escape', 'settings', 'fit'].includes(command)) return;
    event.preventDefault();
    switch (command) {
      case 'left':
      case 'right':
        turn(command);
        break;
      case 'up':
      case 'down':
        viewRef.current?.scrollBy({ top: command === 'down' ? 80 : -80 });
        break;
      case 'previous':
        goTo(page - 1);
        break;
      case 'next':
        goTo(page + 1);
        break;
      case 'back':
      case 'forward':
        scrollOrTurn(command === 'forward' ? 1 : -1);
        break;
      case 'first':
        goTo(1);
        break;
      case 'last':
        goTo(count);
        break;
      case 'settings':
        togglePanel('settings');
        break;
      case 'fit':
        updateSettings({ ...settings, fit: fit === 'width' ? 'height' : 'width' });
        break;
      case 'escape':
        if (panelRef.current) closePanel();
        else setBarsVisible((visible) => !visible);
    }
  }

  function handleClick(event: MouseEvent<HTMLElement>) {
    if (panelRef.current) {
      closePanel();
      return;
    }
    if (event.detail > 1 && !window.matchMedia('(pointer: coarse)').matches) return;
    if ((event.target as Element).closest('button, a')) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const zone = tapZone((event.clientX - rect.left) / rect.width);
    if (zone === 'center') setBarsVisible((visible) => !visible);
    else turn(zone);
  }

  function handleTouchStart(event: TouchEvent<HTMLElement>) {
    const touch = event.touches[0];
    // Deux doigts, ou une page agrandie : le geste sert à zoomer ou à s'y déplacer.
    if (!touch || event.touches.length > 1 || (window.visualViewport?.scale ?? 1) > 1.01) {
      touchRef.current = null;
      return;
    }
    const view = event.currentTarget;
    const rest = view.scrollWidth - view.clientWidth;
    // De droite à gauche, `scrollLeft` va de 0, à droite, à une valeur négative.
    const left = isRtl ? rest + view.scrollLeft : view.scrollLeft;
    touchRef.current = { x: touch.clientX, y: touch.clientY, canPan: { left: left > 2, right: rest - left > 2 } };
  }

  function handleTouchEnd(event: TouchEvent<HTMLElement>) {
    const from = touchRef.current;
    const touch = event.changedTouches[0];
    touchRef.current = null;
    if (!from || !touch || panelRef.current) return;
    const side = swipeSide(touch.clientX - from.x, touch.clientY - from.y);
    // Page plus large que l'écran : le balayage la fait d'abord défiler jusqu'à son bord.
    if (side && !from.canPan[side]) turn(side);
  }

  const place = t('comic.place', { page: target ?? page, count });

  return (
    <div className="reader reader--comic">
      <main
        // Une nouvelle page s'affiche depuis son début, sans hériter du défilement de la précédente.
        key={`${page}-${direction}`}
        ref={viewRef}
        className={`reader-page comic-view comic-view--${fit}`}
        dir={direction}
        aria-label={book.title}
        aria-busy={state.kind === 'loading'}
        onClick={handleClick}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => (touchRef.current = null)}
      >
        {state.kind === 'ready' && <img className="comic-image" src={state.url} alt={place} decoding="sync" draggable={false} />}
        {state.kind === 'loading' && (
          <p className="comic-note comic-note--loading muted" dir="auto">
            {t('comic.loadingPage')}
          </p>
        )}
        {state.kind === 'error' && (
          <div className="comic-note" dir="auto">
            <p className="form-error" role="alert">
              {state.message}
            </p>
            <button type="button" className="btn" onClick={retry}>
              {t('common.retry')}
            </button>
          </div>
        )}
        {state.kind === 'signed-out' && (
          <div className="comic-note" dir="auto">
            <p role="alert">{t('reader.sessionExpired')}</p>
            <a className="btn btn-primary" href={detailPath}>
              {t('login.submit')}
            </a>
          </div>
        )}
      </main>
      <p className="sr-only" role="status">
        {place}
      </p>

      <div ref={barsRef} hidden={!barsVisible}>
        <ReaderTopBar title={book.title} detailPath={detailPath} panelOpen={panel !== null} onLeave={flush}>
          <button
            type="button"
            id="reader-settings"
            className="btn-plain"
            aria-label={t('reader.settings')}
            aria-expanded={panel === 'settings'}
            onClick={() => togglePanel('settings')}
          >
            <SettingsIcon size={24} />
          </button>
        </ReaderTopBar>
        <footer className="reader-bar reader-bar--bottom comic-bar" dir={direction}>
          <button type="button" className="btn-plain reader-previous" aria-label={t('reader.previousPage')} disabled={page === 1} onClick={() => goTo(page - 1)}>
            <ChevronIcon size={24} />
          </button>
          <div className="comic-place">
            <span aria-hidden="true" dir="auto">
              {place}
            </span>
            <input
              type="range"
              min={1}
              max={count}
              value={target ?? page}
              aria-label={t('comic.goToPage')}
              aria-valuetext={place}
              onChange={(event) => setTarget(Number(event.target.value))}
            />
          </div>
          <button type="button" className="btn-plain reader-next" aria-label={t('reader.nextPage')} disabled={page === count} onClick={() => goTo(page + 1)}>
            <ChevronIcon size={24} />
          </button>
        </footer>
      </div>

      {(deviceStart || saveError) && (
        <div className="reader-messages">
          {deviceStart && (
            <div className="reader-message" role="status">
              <p>{t('comic.resumed', { page: start.page, device: deviceStart.name })}</p>
              {deviceStart.webPage !== null && (
                <button type="button" className="btn" onClick={() => goTo(deviceStart.webPage ?? page)}>
                  {t('comic.backToWeb', { page: deviceStart.webPage })}
                </button>
              )}
              <button type="button" className="btn-plain" aria-label={t('reader.closeMessage')} onClick={() => setDeviceStart(null)}>
                <CloseIcon size={20} />
              </button>
            </div>
          )}
          {saveError && (
            <p className="reader-message form-error" role="alert">
              {saveError}
            </p>
          )}
        </div>
      )}

      {panel === 'settings' && (
        <ComicSettingsPanel
          fit={fit}
          direction={direction}
          onFit={(value) => updateSettings({ ...settings, fit: value })}
          onDirection={(value) => updateSettings(withDirection(settings, book.id, value))}
          onClose={closePanel}
        />
      )}
    </div>
  );
}
