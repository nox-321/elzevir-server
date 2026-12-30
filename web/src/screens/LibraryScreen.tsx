import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ApiError,
  api,
  formatError,
  type BookFormat,
  type BookSort,
  type BookStatus,
  type DeviceFilter,
  type ListedBook,
  type RatingFilter,
  type BulkChanges,
  type SeriesSummary,
  type Share,
  type ShareFilter,
  type ShelfSummary,
  type TagSummary,
} from '../api';
import { CountLink } from '../components/CountLink';
import { AddBooksPanel } from '../components/AddBooksPanel';
import { BookCard, menuTriggerId, type ViewMode } from '../components/BookCard';
import { BulkEditStatus } from '../components/BulkEditStatus';
import { GettingStarted } from '../components/GettingStarted';
import { DEVICE_PILLS, FilterPanel, Pill, STATUS_PILLS } from '../components/FilterPanel';
import { BackIcon, CloseIcon, FilterIcon, PlusIcon, SearchIcon, SelectIcon } from '../components/Icons';
import type { Notify } from '../components/Notice';
import { SeriesGaps } from '../components/SeriesGaps';
import { InstallBanner } from '../components/InstallBanner';
import { SelectionBar } from '../components/SelectionBar';
import { ShareDialog } from '../components/ShareDialog';
import { ViewToggle } from '../components/ViewToggle';
import { focusById } from '../focus';
import { useTranslate } from '../i18n/useTranslate';
import type { LibraryPanel } from '../layers';
import { shareMessage, unshareConsequence } from '../sharing';
import {
  bulkMessage,
  concernedBooks,
  EMPTY_SELECTION,
  isPageSelected,
  runBatch,
  selectionTitle,
  toggleBook,
  togglePage,
  toSelection,
  type BulkAction,
  type Selection,
} from '../selection';
import { NO_SEND_OPTIONS, pendingIds, type SendChoice, type SendOptions } from '../sending';
import type { LibraryMode } from '../sharing';
import { uploadSummary } from '../uploads';
import { afterLongPressRelease } from '../useLongPress';
import { useUploads } from '../useUploads';

interface LibraryScreenProps {
  /** Guide « Pour commencer » ; `null` si ce compte ne le voit pas. */
  guide: { phoneDone: boolean; onHide: () => Promise<void> } | null;
  libraryMode: LibraryMode;
  /** Étagère affichée ; portée par l'adresse (`/?shelf=<id>`). */
  shelfId: number | null;
  onShelfChange: (shelfId: number | null) => void;
  panel: LibraryPanel | null;
  onOpenPanel: (panel: LibraryPanel) => void;
  onClosePanel: () => void;
  selecting: boolean;
  onStartSelecting: () => void;
  onStopSelecting: () => void;
  /** Emplacement de la barre d'actions, à la place de la navigation. */
  selectionSlot: HTMLElement | null;
  onOpenBook: (id: number) => void;
  onEditBook: (id: number) => void;
  onPairDevice: () => void;
  onNavigate: (path: string) => void;
  notify: Notify;
  dismissNotice: () => void;
  onUnauthorized: () => void;
}

const PER_PAGE = 24;
const VIEW_STORAGE_KEY = 'elzevir.library.view';

function readSavedView(): ViewMode {
  try {
    const saved = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (saved === 'grid' || saved === 'list') return saved;
  } catch {
    // localStorage indisponible
  }
  return 'grid';
}

function saveView(mode: ViewMode): void {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, mode);
  } catch {
    // localStorage indisponible
  }
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function LibraryScreen({
  guide,
  libraryMode,
  shelfId,
  onShelfChange,
  panel,
  onOpenPanel,
  onClosePanel,
  selecting,
  onStartSelecting,
  onStopSelecting,
  selectionSlot,
  onOpenBook,
  onEditBook,
  onPairDevice,
  onNavigate,
  notify,
  dismissNotice,
  onUnauthorized,
}: LibraryScreenProps) {
  const t = useTranslate();
  const [books, setBooks] = useState<ListedBook[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);

  // L'étagère peut changer hors de cet écran (navigation, retour arrière) : on repart de la première page.
  const [pagedShelfId, setPagedShelfId] = useState(shelfId);
  if (pagedShelfId !== shelfId) {
    setPagedShelfId(shelfId);
    setPage(1);
  }

  const [statusFilter, setStatusFilter] = useState<BookStatus | null>(null);
  const [shareFilter, setShareFilter] = useState<ShareFilter | null>(null);
  const [deviceFilter, setDeviceFilter] = useState<DeviceFilter | null>(null);
  const [formatFilter, setFormatFilter] = useState<BookFormat | null>(null);
  const [ratingFilter, setRatingFilter] = useState<RatingFilter | null>(null);
  const [sort, setSort] = useState<BookSort>('added');
  const [hasDevice, setHasDevice] = useState(true);
  /** `null` tant que la première réponse n'est pas là. */
  const [hasBooks, setHasBooks] = useState<boolean | null>(null);
  const [sending, setSending] = useState<SendOptions>(NO_SEND_OPTIONS);
  const [seriesFilter, setSeriesFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');

  const [seriesList, setSeriesList] = useState<SeriesSummary[]>([]);
  const [tags, setTags] = useState<TagSummary[]>([]);
  const [shelves, setShelves] = useState<ShelfSummary[]>([]);
  const [facetsLoaded, setFacetsLoaded] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>(readSavedView);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<number | null>(null);
  /** Livre dont le menu des liseuses est ouvert. */
  const [sendMenuId, setSendMenuId] = useState<number | null>(null);
  const [sharingBook, setSharingBook] = useState<ListedBook | null>(null);

  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const [running, setRunning] = useState<{ processed: number; total: number } | null>(null);
  const [failure, setFailure] = useState<ReactNode>(null);
  /** Compte les corrections de plusieurs livres lancées d'ici. */
  const [bulkEdits, setBulkEdits] = useState(0);
  // Sortie de la sélection, quel que soit le chemin (bouton, Échap, retour arrière).
  if (!selecting && (selection.size > 0 || failure)) {
    setSelection(EMPTY_SELECTION);
    setFailure(null);
  }

  const lastLoadRef = useRef(0);
  const busyBooksRef = useRef(new Set<number>());

  const loadFacets = useCallback(async () => {
    try {
      const [nextSeries, nextTags, nextShelves] = await Promise.all([api.listSeries(), api.listTags(), api.listShelves()]);
      setSeriesList(nextSeries);
      setTags(nextTags);
      setShelves(nextShelves);
      setFacetsLoaded(true);
    } catch (err) {
      if (isUnauthorized(err)) onUnauthorized();
    }
  }, [onUnauthorized]);

  const loadBooks = useCallback(async () => {
    // Seule la dernière demande compte : une réponse en retard ne doit pas remplacer la bonne liste.
    const loadId = ++lastLoadRef.current;
    setLoading(true);
    setError(null);
    const filters = {
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(seriesFilter ? { series: seriesFilter } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
      ...(shelfId !== null ? { shelf_id: shelfId } : {}),
      ...(activeQuery ? { q: activeQuery } : {}),
      ...(shareFilter ? { share: shareFilter } : {}),
      ...(deviceFilter ? { device: deviceFilter } : {}),
      ...(formatFilter ? { format: formatFilter } : {}),
      ...(ratingFilter ? { rating: ratingFilter } : {}),
      ...(sort === 'added' ? {} : { sort }),
    };
    try {
      const { items, total: count, has_books, has_device, send_devices, send_choice } = await api.listBooks({ ...filters, page, perPage: PER_PAGE });
      if (loadId !== lastLoadRef.current) return;
      setBooks(items);
      setSendMenuId((current) => (items.some(({ id }) => id === current) ? current : null));
      setTotal(count);
      setHasDevice(has_device);
      setHasBooks(has_books);
      setSending({ devices: send_devices, choice: send_choice });
      // La page a pu disparaître (livres supprimés ou sortis du filtre).
      if (items.length === 0 && page > 1) setPage(Math.max(1, Math.min(page - 1, Math.ceil(count / PER_PAGE))));
    } catch (err) {
      if (isUnauthorized(err)) {
        onUnauthorized();
        return;
      }
      if (loadId === lastLoadRef.current) setError(formatError(err));
    } finally {
      if (loadId === lastLoadRef.current) setLoading(false);
    }
  }, [page, statusFilter, seriesFilter, tagFilter, shelfId, activeQuery, shareFilter, deviceFilter, formatFilter, ratingFilter, sort, onUnauthorized]);

  // Après une action asynchrone, on recharge avec les filtres du moment, pas ceux du départ.
  const loadBooksRef = useRef(loadBooks);
  loadBooksRef.current = loadBooks;
  const selectingRef = useRef(selecting);
  selectingRef.current = selecting;
  const panelRef = useRef(panel);
  panelRef.current = panel;

  const reload = useCallback(async () => {
    await Promise.all([loadFacets(), loadBooksRef.current()]);
  }, [loadFacets]);

  useEffect(() => {
    void loadFacets();
  }, [loadFacets]);

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  // Adresse gardée en favori ou dans l'historique alors que l'étagère a été supprimée
  useEffect(() => {
    if (facetsLoaded && shelfId !== null && !shelves.some((shelf) => shelf.id === shelfId)) {
      onShelfChange(null);
    }
  }, [facetsLoaded, shelves, shelfId, onShelfChange]);

  // Debounce 300 ms sur la recherche
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === activeQuery) return;
    const timer = window.setTimeout(() => {
      setPage(1);
      setActiveQuery(trimmed);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, activeQuery]);

  function reportError(err: unknown) {
    if (isUnauthorized(err)) onUnauthorized();
    else notify('error', formatError(err));
  }

  const uploads = useUploads({
    onUnauthorized,
    onFinished: (items) => {
      if (panelRef.current !== 'import') notify('info', uploadSummary(items));
      if (items.some((item) => item.state.kind === 'done')) void reload();
    },
  });

  // Quand un volet ou la sélection s'ouvre ou se ferme, le bouton utilisé disparaît : le focus suit.
  const previousRef = useRef({ panel, selecting });
  const clearUploads = uploads.clear;
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = { panel, selecting };
    if (panel !== previous.panel) {
      window.scrollTo(0, 0);
      if (previous.panel === 'import') clearUploads();
      if (panel) focusById('library-panel-close');
      else focusById(previous.panel === 'import' ? 'library-add' : 'library-filters');
    } else if (selecting !== previous.selecting) {
      focusById(selecting ? 'selection-title' : 'library-select');
    }
  }, [panel, selecting, clearUploads]);

  const menuOpen = openMenuId !== null;
  const runningBatch = running !== null;
  useEffect(() => {
    if (menuOpen || (!panel && !selecting)) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (panel) onClosePanel();
      else if (!runningBatch) onStopSelecting();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [menuOpen, panel, selecting, runningBatch, onClosePanel, onStopSelecting]);

  function changeFilter(change: () => void) {
    change();
    setPage(1);
  }

  function changeView(mode: ViewMode) {
    setViewMode(mode);
    saveView(mode);
  }

  function goToPage(next: number) {
    setPage(next);
    window.scrollTo(0, 0);
  }

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    changeFilter(() => setActiveQuery(searchInput.trim()));
  }

  function handleClearSearch() {
    changeFilter(() => {
      setSearchInput('');
      setActiveQuery('');
    });
    focusById('library-search');
  }

  function handleResetFilters() {
    changeFilter(() => {
      setSearchInput('');
      setActiveQuery('');
      setStatusFilter(null);
      setShareFilter(null);
      setDeviceFilter(null);
      setFormatFilter(null);
      setRatingFilter(null);
      setSort('added');
      setSeriesFilter('');
      setTagFilter('');
      onShelfChange(null);
    });
  }

  function closeMenu(bookId: number, restoreFocus = true) {
    setOpenMenuId((current) => (current === bookId ? null : current));
    // Un court délai laisse passer le clic en cours, qui déplacerait le focus.
    if (restoreFocus) window.setTimeout(() => focusById(menuTriggerId(bookId)), 50);
  }

  function closeSharing(bookId: number) {
    setSharingBook(null);
    focusById(menuTriggerId(bookId));
  }

  function closeSendMenu(bookId: number) {
    setSendMenuId(null);
    focusById(menuTriggerId(bookId));
  }

  /** Une seule action à la fois par livre ; les erreurs s'affichent dans la barre du bas. */
  async function withBook(bookId: number, action: () => Promise<void>) {
    if (busyBooksRef.current.has(bookId)) return;
    busyBooksRef.current.add(bookId);
    try {
      await action();
    } catch (err) {
      reportError(err);
    } finally {
      busyBooksRef.current.delete(bookId);
    }
  }

  function patchBook(bookId: number, patch: Partial<ListedBook>) {
    setBooks((prev) => prev.map((item) => (item.id === bookId ? { ...item, ...patch } : item)));
  }

  /** Annule ce que `setMarked` vient de faire, sans toucher aux envois déjà prévus avant. */
  function undoMarked(before: ListedBook, after: ListedBook, enabled: boolean) {
    const [had, has] = [pendingIds(before), pendingIds(after)];
    if (enabled) {
      const added = has.filter((id) => !had.includes(id));
      if (!before.sync_enabled) setMarked(after, false, null, false);
      else if (added.length > 0) setMarked(after, false, added, false);
      return;
    }
    const removed = had.filter((id) => !has.includes(id));
    setMarked(after, true, removed.length === 0 || removed.length === sending.devices.length ? null : removed, false);
  }

  /** Depuis la ligne d'une liseuse : le menu, resté ouvert, montre le résultat ; il se referme sur une erreur. */
  function syncDevice(book: ListedBook, enabled: boolean, device: number): Promise<void> {
    return withBook(book.id, async () => {
      try {
        patchBook(book.id, await api.updateBookSync(book.id, enabled, [device]));
        if (enabled) setSending((prev) => ({ ...prev, choice: [device] }));
      } catch (err) {
        closeSendMenu(book.id);
        throw err;
      }
    });
  }

  function setMarked(book: ListedBook, enabled: boolean, devices: SendChoice, undoable: boolean) {
    void withBook(book.id, async () => {
      let after = book;
      // Annuler pour une liseuse peut laisser le livre marqué pour une autre : seule la réponse le dit.
      if (devices === null || enabled) patchBook(book.id, { sync_enabled: enabled });
      try {
        after = { ...book, ...(await api.updateBookSync(book.id, enabled, devices, !undoable)) };
        patchBook(book.id, after);
        if (enabled && undoable) setSending((prev) => ({ ...prev, choice: devices }));
      } catch (err) {
        patchBook(book.id, { sync_enabled: book.sync_enabled });
        throw err;
      }
      if (undoable && enabled && !hasDevice) {
        notify('info', t('device.markedUnknown'), onPairDevice, t('pairing.title'));
      } else if (undoable) {
        notify('info', t(enabled ? 'device.marked' : 'device.unmarked'), () => {
          dismissNotice();
          undoMarked(book, after, enabled);
          focusById(menuTriggerId(book.id));
        });
      }
      // Le livre quitte ou rejoint la liste filtrée.
      if (deviceFilter === 'pending') void afterLongPressRelease().then(() => loadBooksRef.current());
    });
  }

  function handleStatus(book: ListedBook, status: BookStatus) {
    closeMenu(book.id);
    if (status === book.status) return;
    void withBook(book.id, async () => {
      patchBook(book.id, await api.updateBookStatus(book.id, status));
      notify('info', t('book.statusChanged', { status: t(`status.${status}`) }));
      // Un livre terminé peut avoir fait marquer le tome suivant.
      if (statusFilter || (status === 'read' && book.series)) void loadBooksRef.current();
    });
  }

  function setShared(book: ListedBook, share: Share, previous: Share | null) {
    closeSharing(book.id);
    void withBook(book.id, async () => {
      patchBook(book.id, await api.updateBookSharing(book.id, share));
      if (previous) {
        notify('info', shareMessage(book.title, share), () => {
          dismissNotice();
          setShared(book, previous, null);
        });
      }
      if (shareFilter) void loadBooksRef.current();
    });
  }

  function handleTrash(book: ListedBook) {
    setOpenMenuId(null);
    void withBook(book.id, async () => {
      await api.deleteBook(book.id);
      notify('info', t('book.trashed', { title: book.title }), () => {
        dismissNotice();
        void withBook(book.id, async () => {
          await api.restoreBook(book.id);
          await reload();
          focusById(menuTriggerId(book.id));
        });
      });
      void reload().then(() => focusById('library-title'));
    });
  }

  function handleToggleShelf(book: ListedBook, shelf: ShelfSummary, isMember: boolean) {
    void withBook(book.id, async () => {
      if (isMember) await api.removeBookFromShelf(shelf.id, book.id);
      else await api.addBookToShelf(shelf.id, book.id);
      patchBook(book.id, {
        shelves: isMember
          ? book.shelves.filter((ref) => ref.id !== shelf.id)
          : [...book.shelves, { id: shelf.id, name: shelf.name }],
      });
      // Le livre quitte la liste affichée ; sinon les compteurs suffisent.
      if (shelfId === shelf.id && isMember) await reload();
      else await loadFacets();
    });
  }

  function handleCreateShelf(book: ListedBook, name: string) {
    void withBook(book.id, async () => {
      const created = await api.createShelf(name);
      await api.addBookToShelf(created.id, book.id);
      await reload();
    });
  }

  async function handleMove(index: number, direction: -1 | 1) {
    if (shelfId === null) return;
    const reordered = [...books];
    const [moved] = reordered.splice(index, 1);
    if (!moved) return;
    reordered.splice(index + direction, 0, moved);
    setBooks(reordered);
    try {
      await api.reorderShelfBooks(
        shelfId,
        reordered.map((item) => item.id),
      );
    } catch (err) {
      reportError(err);
      await loadBooksRef.current();
    }
  }

  function startSelection(book?: ListedBook) {
    setOpenMenuId(null);
    dismissNotice();
    setSelection(book ? toSelection([book]) : EMPTY_SELECTION);
    onStartSelecting();
  }

  function changeSelection(next: Selection) {
    if (running) return;
    setFailure(null);
    setSelection(next);
  }

  function applyAction(action: BulkAction, bookId: number): Promise<unknown> {
    switch (action.kind) {
      case 'sync':
        return api.updateBookSync(bookId, action.enabled, action.devices);
      case 'status':
        return api.updateBookStatus(bookId, action.status);
      case 'shelf':
        return action.add
          ? api.addBookToShelf(action.shelf.id, bookId)
          : api.removeBookFromShelf(action.shelf.id, bookId);
      case 'share':
        return api.updateBookSharing(bookId, action.share);
      case 'trash':
        return api.deleteBook(bookId);
    }
  }

  async function runAction(action: BulkAction) {
    if (running) return;
    const items = concernedBooks(action, selection.values());
    setFailure(null);
    setRunning({ processed: 0, total: items.length });
    const { done, failed, aborted } = await runBatch(items, (item) => applyAction(action, item.id), {
      onProgress: (processed) => setRunning({ processed, total: items.length }),
      isFatal: isUnauthorized,
    });
    setRunning(null);
    if (aborted) {
      onUnauthorized();
      return;
    }
    const message = bulkMessage(action, done.length, items.length);
    if (failed.length === 0) {
      if (action.kind === 'sync' && action.enabled && !hasDevice) {
        notify('info', t('device.markedUnknown'), onPairDevice, t('pairing.title'));
      } else notify('info', message);
      if (selectingRef.current) onStopSelecting();
    } else if (selectingRef.current) {
      setSelection(toSelection(failed.map(({ item }) => item)));
      setFailure(
        <div role="alert" className="selection-failure">
          <p>{t('selection.failure', { message })}</p>
          <ul>
            {failed.map(({ item, error: reason }) => (
              <li key={item.id}>{t('selection.failedBook', { title: item.title, reason: formatError(reason) })}</li>
            ))}
          </ul>
        </div>,
      );
    } else {
      // La sélection a été quittée pendant l'action (retour arrière).
      notify('error', t('selection.failureShort', { message }));
    }
    await reload();
  }

  async function handleIgnoreGaps(series: string, ignored: boolean) {
    try {
      await api.ignoreSeriesGaps(series, ignored);
      await loadFacets();
      focusById('series-gaps-btn');
    } catch (err) {
      reportError(err);
    }
  }

  async function handleBulkEdit(ids: number[], changes: BulkChanges) {
    try {
      await api.startBulkEdit(ids, changes);
      setBulkEdits((count) => count + 1);
      if (selectingRef.current) onStopSelecting();
    } catch (err) {
      reportError(err);
    }
  }

  async function handleCreateShelfForSelection(name: string) {
    try {
      const shelf = await api.createShelf(name);
      await loadFacets();
      await runAction({ kind: 'shelf', shelf, add: true });
    } catch (err) {
      reportError(err);
    }
  }

  const shownSeries = seriesList.find(({ series }) => series === seriesFilter);
  const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));
  const hasFilters =
    statusFilter !== null ||
    shareFilter !== null ||
    deviceFilter !== null ||
    formatFilter !== null ||
    ratingFilter !== null ||
    seriesFilter !== '' ||
    tagFilter !== '' ||
    shelfId !== null ||
    activeQuery !== '';
  // Filtres sans pastille visible, donc signalés sur le bouton.
  const hiddenFilters = [
    statusFilter === 'archived',
    shareFilter !== null,
    deviceFilter !== null,
    formatFilter !== null,
    ratingFilter !== null,
    seriesFilter !== '',
    tagFilter !== '',
    shelfId !== null,
  ].filter(Boolean).length;
  const canReorderShelf =
    shelfId !== null &&
    statusFilter === null &&
    shareFilter === null &&
    deviceFilter === null &&
    formatFilter === null &&
    ratingFilter === null &&
    sort === 'added' &&
    seriesFilter === '' &&
    tagFilter === '' &&
    shelves.find(({ id }) => id === shelfId)?.rule === null &&
    activeQuery === '' &&
    total > 1 &&
    total <= PER_PAGE;
  const manualShelves = shelves.filter(({ rule }) => rule === null);
  const firstLoad = loading && books.length === 0;
  const emptyMessage = !hasFilters
    ? 'library.empty'
    : hiddenFilters === 1 && statusFilter === null && activeQuery === '' && (deviceFilter === 'pending' || deviceFilter === 'present')
      ? (`library.empty.${deviceFilter}` as const)
      : 'library.noMatch';

  const tools = (
    <div className="library-tools">
      <form className="search-form" onSubmit={handleSearchSubmit} role="search">
        <label className="sr-only" htmlFor="library-search">
          {t('library.searchLabel')}
        </label>
        <div className="search-field">
          <SearchIcon size={20} className="search-icon" />
          <input
            id="library-search"
            type="search"
            className="search-input"
            placeholder={t('library.searchPlaceholder')}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
          />
          {searchInput !== '' && (
            <button type="button" className="search-clear" aria-label={t('library.clearSearch')} onClick={handleClearSearch}>
              <CloseIcon size={16} />
            </button>
          )}
        </div>
      </form>
      <button
        type="button"
        id="library-filters"
        className={`btn-icon library-filters${hiddenFilters > 0 ? ' btn-icon-active' : ''}`}
        aria-label={hiddenFilters > 0 ? t('filters.titleActive', { count: hiddenFilters }) : t('filters.title')}
        onClick={() => {
          setOpenMenuId(null);
          onOpenPanel('filters');
        }}
      >
        <FilterIcon size={22} />
        {hiddenFilters > 0 && (
          <span className="filter-count" aria-hidden="true">
            {hiddenFilters}
          </span>
        )}
      </button>
    </div>
  );

  function pillLabel(status: BookStatus | null, label: string): string {
    return statusFilter === status && !firstLoad && !error ? `${label} ${total}` : label;
  }

  return (
    <div className="library">
      {panel ? (
        <header className="library-head">
          <h1>{t(panel === 'import' ? 'library.add' : 'library.title')}</h1>
          <button
            type="button"
            id="library-panel-close"
            className="btn-text"
            aria-label={t(panel === 'import' ? 'uploads.close' : 'filters.close')}
            onClick={onClosePanel}
          >
            {t('common.close')}
          </button>
        </header>
      ) : selecting ? (
        <>
          <header className="selection-head">
            <button
              type="button"
              className="btn-plain"
              aria-label={t('selection.leave')}
              disabled={runningBatch}
              onClick={onStopSelecting}
            >
              <BackIcon size={24} />
            </button>
            <h1 id="selection-title" tabIndex={-1} aria-live="polite">
              {selectionTitle(selection.size)}
            </h1>
            <button
              type="button"
              className="btn-text"
              aria-label={t(isPageSelected(selection, books) ? 'selection.unselectPage' : 'selection.selectPage')}
              disabled={runningBatch || books.length === 0}
              onClick={() => changeSelection(togglePage(selection, books))}
            >
              {t(isPageSelected(selection, books) ? 'selection.none' : 'selection.all')}
            </button>
          </header>
          {tools}
        </>
      ) : (
        <header className="library-head">
          <h1 id="library-title" tabIndex={-1}>
            {t('library.title')}
          </h1>
          <div className="library-actions">
            <button
              type="button"
              id="library-select"
              className="btn library-select"
              aria-label={t('library.select')}
              disabled={books.length === 0}
              onClick={() => startSelection()}
            >
              <SelectIcon />
              <span className="library-select-label">{t('library.select')}</span>
            </button>
            <button
              type="button"
              id="library-add"
              className="btn btn-primary library-add"
              aria-label={t('library.add')}
              onClick={() => {
                setOpenMenuId(null);
                onOpenPanel('import');
              }}
            >
              <PlusIcon size={22} />
              <span className="library-add-label">{t('library.add')}</span>
            </button>
          </div>
          {tools}
        </header>
      )}

      {panel === null && !selecting && (
        <>
          {guide && hasBooks !== null && (
            <GettingStarted
              done={{ book: hasBooks, device: hasDevice, phone: guide.phoneDone }}
              onAddBook={() => onOpenPanel('import')}
              onNavigate={onNavigate}
              onHide={guide.onHide}
            />
          )}
          <InstallBanner guided={guide !== null && !guide.phoneDone} />
          <BulkEditStatus version={bulkEdits} onProgress={() => void reload()} onUnauthorized={onUnauthorized} />
          <CountLink to="corrections" place="library" onNavigate={onNavigate} />
          <CountLink to="duplicates" place="library" onNavigate={onNavigate} />
          {shownSeries && <SeriesGaps series={shownSeries} onIgnore={(ignored) => void handleIgnoreGaps(shownSeries.series, ignored)} />}
        </>
      )}

      {panel === 'import' && (
        <AddBooksPanel items={uploads.items} onAddFiles={uploads.addFiles} onOpenBook={onOpenBook} />
      )}

      {panel === 'filters' && (
        <FilterPanel
          status={statusFilter}
          onStatusChange={(status) => changeFilter(() => setStatusFilter(status))}
          device={deviceFilter}
          onDeviceChange={(device) => changeFilter(() => setDeviceFilter(device))}
          share={libraryMode === 'private' ? shareFilter : undefined}
          onShareChange={(share) => changeFilter(() => setShareFilter(share))}
          format={formatFilter}
          onFormatChange={(format) => changeFilter(() => setFormatFilter(format))}
          series={seriesFilter}
          seriesList={seriesList}
          onSeriesChange={(series) => changeFilter(() => setSeriesFilter(series))}
          tag={tagFilter}
          tags={tags}
          onTagChange={(tag) => changeFilter(() => setTagFilter(tag))}
          shelfId={shelfId}
          shelves={shelves}
          onShelfChange={onShelfChange}
          rating={ratingFilter}
          onRatingChange={(rating) => changeFilter(() => setRatingFilter(rating))}
          sort={sort}
          onSortChange={(next) => changeFilter(() => setSort(next))}
          view={viewMode}
          onViewChange={changeView}
          resultCount={loading ? null : total}
          onReset={handleResetFilters}
          onClose={onClosePanel}
        />
      )}

      {panel === null && (
        <div className="library-pills-row">
          <div className="status-pills" role="group" aria-label={t('library.statusFilter')}>
            <Pill active={statusFilter === null} onClick={() => changeFilter(() => setStatusFilter(null))}>
              {pillLabel(null, t('filters.all'))}
            </Pill>
            {STATUS_PILLS.map((status) => (
              <Pill
                key={status}
                active={statusFilter === status}
                onClick={() => changeFilter(() => setStatusFilter(status))}
              >
                {pillLabel(status, t(`status.${status}`))}
              </Pill>
            ))}
          </div>
          <div className="pill-wide" role="group" aria-label={t('filters.device')}>
            {DEVICE_PILLS.map((device) => (
              <Pill
                key={device}
                active={deviceFilter === device}
                onClick={() => changeFilter(() => setDeviceFilter(deviceFilter === device ? null : device))}
              >
                {t(`filters.device.${device}`)}
              </Pill>
            ))}
          </div>
          <div className="library-view">
            <ViewToggle view={viewMode} onChange={changeView} />
          </div>
        </div>
      )}

      <section
        className={`library-results${panel === 'filters' ? ' library-results--covered' : ''}`}
        aria-label={t('library.list')}
        aria-busy={loading}
        hidden={panel === 'import'}
      >
        {error && (
          <div className="library-error">
            <p className="form-error" role="alert">
              {error}
            </p>
            <button type="button" className="btn" onClick={() => void reload()}>
              {t('common.retry')}
            </button>
          </div>
        )}

        {firstLoad ? (
          <p className="muted">{t('library.loading')}</p>
        ) : books.length === 0 ? (
          !error && (
            <div className="card empty-state">
              <p>{t(emptyMessage)}</p>
              {hasFilters && (
                <button type="button" className="btn" onClick={handleResetFilters}>
                  {t('library.resetFilters')}
                </button>
              )}
            </div>
          )
        ) : (
          <ul className={viewMode === 'grid' ? 'book-grid' : 'book-list'}>
            {books.map((book, index) => (
              <BookCard
                key={book.id}
                book={book}
                sending={sending}
                view={viewMode}
                shelves={manualShelves}
                menuOpen={openMenuId === book.id}
                sendMenuOpen={sendMenuId === book.id}
                selected={selecting ? selection.has(book.id) : null}
                move={
                  canReorderShelf
                    ? {
                        canMoveUp: index > 0,
                        canMoveDown: index < books.length - 1,
                        onMove: (direction) => void handleMove(index, direction),
                      }
                    : null
                }
                onOpen={() => onOpenBook(book.id)}
                onToggleMenu={() => setOpenMenuId((current) => (current === book.id ? null : book.id))}
                onCloseMenu={(restoreFocus) => closeMenu(book.id, restoreFocus)}
                onChooseDevices={() => {
                  closeMenu(book.id, false);
                  setSendMenuId(book.id);
                }}
                onCloseSendMenu={() => {
                  closeSendMenu(book.id);
                  // Le livre a pu quitter la liste filtrée.
                  if (deviceFilter === 'pending') void loadBooksRef.current();
                }}
                onSyncDevice={(enabled, device) => syncDevice(book, enabled, device)}
                onToggleSelected={() => changeSelection(toggleBook(selection, book))}
                onStartSelection={() => startSelection(book)}
                onSync={(enabled, devices) => {
                  if (openMenuId === book.id) closeMenu(book.id);
                  setMarked(book, enabled, devices, true);
                }}
                onStatus={(status) => handleStatus(book, status)}
                onToggleShelf={(shelf, isMember) => handleToggleShelf(book, shelf, isMember)}
                onCreateShelf={(name) => handleCreateShelf(book, name)}
                onEdit={() => onEditBook(book.id)}
                onShare={() => {
                  closeMenu(book.id, false);
                  setSharingBook(book);
                }}
                onTrash={() => handleTrash(book)}
              />
            ))}
          </ul>
        )}

        {sharingBook && (
          <ShareDialog
            title={t('book.shareNamed', { title: sharingBook.title })}
            bookId={sharingBook.id}
            consequence={t(unshareConsequence(sharingBook))}
            onSubmit={(share, previous) => setShared(sharingBook, share, previous)}
            onClose={() => closeSharing(sharingBook.id)}
          />
        )}

        {totalPages > 1 && (
          <nav className="pagination" aria-label={t('library.pagination')}>
            <button type="button" className="btn" disabled={page <= 1 || loading} onClick={() => goToPage(page - 1)}>
              {t('library.previous')}
            </button>
            <span className="muted">{t('library.page', { page, total: totalPages })}</span>
            <button
              type="button"
              className="btn"
              disabled={page >= totalPages || loading}
              onClick={() => goToPage(page + 1)}
            >
              {t('library.next')}
            </button>
          </nav>
        )}
      </section>

      {selecting &&
        selectionSlot &&
        createPortal(
          <SelectionBar
            selection={selection}
            sending={sending}
            sharing={libraryMode === 'private'}
            shelves={manualShelves}
            seriesList={seriesList}
            running={running}
            failure={failure}
            onRun={(action) => void runAction(action)}
            onCreateShelf={(name) => void handleCreateShelfForSelection(name)}
            onEdit={(ids, changes) => void handleBulkEdit(ids, changes)}
          />,
          selectionSlot,
        )}
    </div>
  );
}
