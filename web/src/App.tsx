import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, api, formatError, type AccountSettings, type Book, type UserSession } from './api';
import { MainNav } from './components/MainNav';
import { Notice, type NoticeData, type Notify } from './components/Notice';
import { setDateTimeFormats } from './dateFormats';
import { setLanguageChoice } from './i18n/language';
import { useTranslate } from './i18n/useTranslate';
import { eraseAccount, eraseBooks, getOffline, onOfflineEvent, openAccount, refreshBooks, subscribeToOffline, syncPositions } from './offline/books';
import { OfflineBanner } from './components/OfflineBanner';
import { IN_APP_STATE, isInApp, NO_LAYERS, parseLayers, type Layers, type LibraryPanel } from './layers';
import { device, useInstall } from './install/install';
import { focusById } from './focus';
import { canOpenPanel } from './modulePanel';
import { bookPath, editPath, enrichPath, libraryPath, PAIRING_PATH, pageTitle, parseRoute, type Route } from './routes';
import { ApplicationScreen } from './screens/ApplicationScreen';
import { BookDetailScreen } from './screens/BookDetailScreen';
import { BookEditScreen } from './screens/BookEditScreen';
import { CorrectionsScreen } from './screens/CorrectionsScreen';
import { DuplicatesScreen } from './screens/DuplicatesScreen';
import { EnrichScreen } from './screens/EnrichScreen';
import { HighlightsScreen } from './screens/HighlightsScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { LoginScreen } from './screens/LoginScreen';
import { ModuleScreen } from './screens/ModuleScreen';
import { OfflineScreen } from './screens/OfflineScreen';
import { PasswordChangeScreen } from './screens/PasswordChangeScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { ShareScreen } from './screens/ShareScreen';
import { ShelvesScreen } from './screens/ShelvesScreen';
import { StatisticsScreen } from './screens/StatisticsScreen';
import { TrashScreen } from './screens/TrashScreen';
import { useServerModules } from './useServerModules';

/** Écran affiché et ce qui le recouvre, toujours lus depuis l'historique du navigateur. */
interface View {
  route: Route;
  layers: Layers;
}

function currentView(): View {
  const route = parseRoute(window.location.pathname, window.location.search);
  return { route, layers: route.kind === 'library' ? parseLayers(window.history.state) : NO_LAYERS };
}

/** Distingue les écrans ; changer d'étagère ou de volet n'en change pas. */
function screenKey(route: Route): string {
  if (route.kind === 'module') return `module-${route.moduleId}`;
  return 'bookId' in route ? `${route.kind}-${route.bookId}` : route.kind;
}

export function App() {
  const t = useTranslate();
  const [user, setUser] = useState<UserSession | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [bootError, setBootError] = useState<{ message: string; isOffline: boolean } | null>(null);
  const offline = useSyncExternalStore(subscribeToOffline, getOffline);
  const [view, setView] = useState<View>(currentView);
  const { route, layers } = view;
  const viewRef = useRef(view);
  viewRef.current = view;
  const closingRef = useRef(false);
  const [selectionSlot, setSelectionSlot] = useState<HTMLElement | null>(null);
  const [notice, setNotice] = useState<NoticeData | null>(null);
  const noticeKeyRef = useRef(0);
  /** Message à afficher sur l'écran suivant. */
  const nextNoticeRef = useRef<(() => void) | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  /** Avant l'affichage : les écrans du compte écrivent leurs dates à son format. */
  const openSession = useCallback((account: UserSession) => {
    setDateTimeFormats(account);
    setUser(account);
    void openAccount(account.id).then(refreshBooks);
  }, []);

  const checkSession = useCallback(async () => {
    setCheckingSession(true);
    setBootError(null);
    try {
      openSession(await api.me());
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        void eraseBooks();
      } else {
        setBootError({ message: formatError(err), isOffline: err instanceof ApiError && (err.status === 0 || err.status >= 502) });
      }
    } finally {
      setCheckingSession(false);
    }
  }, [openSession]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  // Avant l'affichage : le premier écran du compte est déjà dans sa langue.
  const accountLanguage = user?.language;
  const sessionKnown = !checkingSession && bootError === null;
  useLayoutEffect(() => {
    if (sessionKnown) setLanguageChoice(accountLanguage);
  }, [sessionKnown, accountLanguage]);

  const handleSettingsChange = useCallback((change: Partial<AccountSettings>) => {
    setDateTimeFormats(change);
    setUser((current) => current && { ...current, ...change });
  }, []);

  const notify = useCallback<Notify>((kind, message, onAction, actionLabel) => {
    noticeKeyRef.current += 1;
    setNotice({ key: noticeKeyRef.current, kind, message, ...(onAction ? { onAction } : {}), ...(actionLabel ? { actionLabel } : {}) });
  }, []);
  const dismissNotice = useCallback(() => setNotice(null), []);

  const isSignedIn = user !== null;
  useEffect(() => {
    if (!isSignedIn) return;
    const refresh = () => void refreshBooks();
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [isSignedIn]);

  const showView = useCallback((next: View) => {
    if (screenKey(viewRef.current.route) !== screenKey(next.route)) {
      setNotice(null);
      nextNoticeRef.current?.();
      nextNoticeRef.current = null;
    }
    setView(next);
  }, []);

  useEffect(() => {
    function handlePopState() {
      closingRef.current = false;
      const previous = viewRef.current;
      let next = currentView();
      if (previous.layers.depth > next.layers.depth && previous.route.kind === 'library' && next.route.kind === 'library') {
        // On referme un volet ou la sélection : l'étagère choisie entre-temps reste affichée.
        if (previous.route.shelfId !== next.route.shelfId) {
          window.history.replaceState(window.history.state, '', libraryPath(previous.route.shelfId));
          next = currentView();
        }
        if (next.layers.depth === 0) window.history.scrollRestoration = 'auto';
      }
      showView(next);
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [showView]);

  useEffect(
    () =>
      onOfflineEvent((event) => {
        if (event.kind === 'signed-out') handleUnauthorizedRef.current();
        else if (event.kind === 'ready') notify('info', t('offline.kept', { title: event.title }));
        else notify('error', event.message);
      }),
    [notify, t],
  );

  // L'application installée se signale au serveur : le guide de l'ordinateur coche alors cette étape.
  const { isInstalled } = useInstall();
  const mustReportInstall = isInstalled && device.system !== 'other' && user?.app_installed === false && !user.must_change_password;
  useEffect(() => {
    if (!mustReportInstall) return;
    api.updateAccount({ app_installed: true }).then(handleSettingsChange, () => undefined);
  }, [mustReportInstall, handleSettingsChange]);

  const signedOut = !user;
  const mustChangePassword = user?.must_change_password === true;
  const screen = screenKey(route);
  const handleUnauthorized = useCallback(() => {
    setUser(null);
    void eraseBooks();
  }, []);
  const handleUnauthorizedRef = useRef(handleUnauthorized);
  const adminId = user?.role === 'admin' && !mustChangePassword ? user.id : null;
  const serverModules = useServerModules(adminId, screen, handleUnauthorized);
  const openModule = route.kind === 'module' ? serverModules.modules?.find(({ id }) => id === route.moduleId) : undefined;
  const moduleTitle = openModule && canOpenPanel(openModule) ? openModule.ui?.title : undefined;
  useEffect(() => {
    document.title = signedOut ? t('page.login') : mustChangePassword ? t('page.password') : pageTitle(route, moduleTitle);
  }, [route, moduleTitle, signedOut, mustChangePassword, t]);

  // Le bouton qui a changé d'écran a disparu avec l'ancien : le clavier repart du contenu.
  useEffect(() => {
    if (document.activeElement === document.body) mainRef.current?.focus({ preventScroll: true });
  }, [screen]);

  const navigate = useCallback((path: string) => {
    if (window.location.pathname + window.location.search !== path || viewRef.current.layers.depth > 0) {
      window.history.pushState(IN_APP_STATE, '', path);
      window.history.scrollRestoration = 'auto';
    }
    showView(currentView());
    window.scrollTo(0, 0);
  }, [showView]);

  /** Revient à l'écran précédent, ou à `parentPath` si la page a été ouverte directement. */
  const goBack = useCallback((parentPath: string) => {
    if (isInApp(window.history.state)) {
      if (closingRef.current) return;
      closingRef.current = true;
      window.history.back();
      return;
    }
    window.history.replaceState(null, '', parentPath);
    showView(currentView());
    window.scrollTo(0, 0);
  }, [showView]);

  const navigateToLibrary = useCallback(() => navigate('/'), [navigate]);
  const navigateToShelf = useCallback((shelfId: number) => navigate(libraryPath(shelfId)), [navigate]);
  const navigateToBook = useCallback((bookId: number) => navigate(bookPath(bookId)), [navigate]);
  const navigateToEdit = useCallback((bookId: number) => navigate(editPath(bookId)), [navigate]);

  const navigateToPairing = useCallback(() => navigate(PAIRING_PATH), [navigate]);

  const navigateToEnrich = useCallback((bookId: number) => navigate(enrichPath(bookId)), [navigate]);

  // Changer de filtre ne crée pas d'entrée d'historique, mais l'adresse reste rechargeable.
  const handleShelfFilterChange = useCallback((shelfId: number | null) => {
    window.history.replaceState(window.history.state, '', libraryPath(shelfId));
    setView(currentView());
  }, []);

  /** Ajoute une couche à la bibliothèque ; le retour arrière la retire. */
  const pushLayers = useCallback((next: Omit<Layers, 'depth'>) => {
    // Le défilement ne doit pas sauter à sa position d'avant quand la couche se referme.
    window.history.scrollRestoration = 'manual';
    const state: Layers = { ...next, depth: viewRef.current.layers.depth + 1 };
    window.history.pushState(state, '');
    setView(currentView());
  }, []);

  const closeLayers = useCallback((count: number) => {
    if (closingRef.current) return;
    closingRef.current = true;
    window.history.go(-count);
  }, []);

  const openPanel = useCallback(
    (panel: LibraryPanel) => pushLayers({ selecting: viewRef.current.layers.selecting, panel }),
    [pushLayers],
  );
  const closePanel = useCallback(() => closeLayers(1), [closeLayers]);

  const startSelecting = useCallback(() => {
    const current = viewRef.current.layers;
    if (current.selecting) return;
    if (current.panel === null) {
      pushLayers({ selecting: true, panel: null });
      return;
    }
    // Depuis les filtres (grand écran), la sélection prend la place du volet.
    window.history.replaceState({ selecting: true, panel: null, depth: current.depth } satisfies Layers, '');
    setView(currentView());
  }, [pushLayers]);

  // Le volet de filtres peut être ouvert par-dessus la sélection.
  const stopSelecting = useCallback(() => closeLayers(viewRef.current.layers.panel ? 2 : 1), [closeLayers]);

  async function hideGuide() {
    try {
      handleSettingsChange(await api.updateAccount({ show_guide: false }));
      notify('info', t('start.hidden'));
      focusById('library-title');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) handleUnauthorized();
      else notify('error', formatError(err));
    }
  }

  async function restoreBook(bookId: number) {
    setNotice(null);
    try {
      await api.restoreBook(bookId);
      navigate(bookPath(bookId));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) handleUnauthorized();
      else notify('error', formatError(err));
    }
  }

  function handleTrashed(book: Book) {
    nextNoticeRef.current = () =>
      notify('info', t('book.trashed', { title: book.title }), () => void restoreBook(book.id));
    goBack('/');
  }

  function handleSaved(book: Book) {
    nextNoticeRef.current = () => notify('info', t(book.details_in_file ? 'book.saved' : 'book.savedDetails'));
    goBack(bookPath(book.id));
  }

  function handleEnriched(bookId: number, coverError: string | null) {
    nextNoticeRef.current = () =>
      coverError === null
        ? notify('info', t('enrich.applied'))
        : notify('error', t('enrich.appliedWithoutCover', { reason: coverError }));
    goBack(bookPath(bookId));
  }

  function handleShareClosed(message?: string) {
    if (message !== undefined) nextNoticeRef.current = () => notify('info', message);
    goBack('/');
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await syncPositions();
      await api.logout();
    } catch {
      // Déconnexion locale même si la session a déjà expiré.
    } finally {
      await eraseAccount();
      setLoggingOut(false);
      setUser(null);
      navigateToLibrary();
    }
  }

  if (checkingSession) {
    return (
      <main className="login-page">
        <p className="muted">{t('login.checkingSession')}</p>
      </main>
    );
  }

  if (bootError?.isOffline && offline.books.some(({ ready }) => ready)) {
    return (
      <main className="container main-content">
        <OfflineScreen onRetry={() => void checkSession()} />
      </main>
    );
  }

  if (bootError) {
    return (
      <main className="login-page">
        <section className="login-box">
          <h1 className="login-title">Elzevir</h1>
          <p className="form-error" role="alert">
            {bootError.message}
          </p>
          <button type="button" className="btn btn-primary login-submit" onClick={() => void checkSession()}>
            {t('common.retry')}
          </button>
        </section>
      </main>
    );
  }

  if (!user) {
    return <LoginScreen onSuccess={openSession} />;
  }

  if (mustChangePassword) {
    return (
      <PasswordChangeScreen
        username={user.username}
        loggingOut={loggingOut}
        onChanged={() => setUser({ ...user, must_change_password: false })}
        onLogout={() => void handleLogout()}
        onUnauthorized={handleUnauthorized}
      />
    );
  }

  return (
    <div className={`app-shell${route.kind === 'edit' || route.kind === 'enrich' ? ' app-shell--editing' : ''}`}>
      {!layers.selecting && <MainNav route={route} modules={serverModules.modules} onNavigate={navigate} />}

      <main className={`container main-content${moduleTitle === undefined ? '' : ' main-content--module'}`} ref={mainRef} tabIndex={-1}>
        <OfflineBanner hidden={route.kind === 'offline'} onNavigate={navigate} />
        {route.kind === 'book' ? (
          <BookDetailScreen
            bookId={route.bookId}
            onBack={() => goBack('/')}
            onEdit={() => navigateToEdit(route.bookId)}
            onEnrich={() => navigateToEnrich(route.bookId)}
            onTrashed={handleTrashed}
            onNavigate={navigate}
            notify={notify}
            onUnauthorized={handleUnauthorized}
          />
        ) : route.kind === 'edit' ? (
          <BookEditScreen
            bookId={route.bookId}
            onCancel={() => goBack(bookPath(route.bookId))}
            onSaved={handleSaved}
            onUnauthorized={handleUnauthorized}
          />
        ) : route.kind === 'enrich' ? (
          <EnrichScreen
            bookId={route.bookId}
            onCancel={() => goBack(bookPath(route.bookId))}
            onApplied={(coverError) => handleEnriched(route.bookId, coverError)}
            onUnauthorized={handleUnauthorized}
          />
        ) : route.kind === 'shelves' ? (
          <ShelvesScreen onOpenShelf={navigateToShelf} notify={notify} onUnauthorized={handleUnauthorized} />
        ) : route.kind === 'highlights' ? (
          <HighlightsScreen key={route.onlyBook} bookId={route.onlyBook} onNavigate={navigate} onUnauthorized={handleUnauthorized} />
        ) : route.kind === 'statistics' ? (
          <StatisticsScreen onNavigate={navigate} onUnauthorized={handleUnauthorized} />
        ) : route.kind === 'trash' ? (
          <TrashScreen
            role={user.role}
            notify={notify}
            onUnauthorized={handleUnauthorized}
          />
        ) : route.kind === 'corrections' ? (
          <CorrectionsScreen onNavigate={navigate} notify={notify} onUnauthorized={handleUnauthorized} />
        ) : route.kind === 'duplicates' ? (
          <DuplicatesScreen onNavigate={navigate} notify={notify} onUnauthorized={handleUnauthorized} />
        ) : route.kind === 'offline' ? (
          <OfflineScreen onBack={() => goBack('/settings')} />
        ) : route.kind === 'application' ? (
          <ApplicationScreen version={user.server_version ?? null} onBack={() => goBack('/settings')} onNavigate={navigate} />
        ) : route.kind === 'share' ? (
          <ShareScreen
            key={route.shareId}
            shareId={route.shareId}
            problem={route.problem}
            onOpenBook={navigateToBook}
            onClose={handleShareClosed}
            notify={notify}
            onUnauthorized={handleUnauthorized}
          />
        ) : route.kind === 'settings' ? (
          <SettingsScreen
            user={user}
            showPairing={route.pairing === true}
            onSettingsChange={handleSettingsChange}
            onModules={serverModules.setModules}
            notify={notify}
            loggingOut={loggingOut}
            onLogout={() => void handleLogout()}
            onNavigate={navigate}
            onUnauthorized={handleUnauthorized}
          />
        ) : route.kind === 'module' ? (
          <ModuleScreen
            key={route.moduleId}
            moduleId={route.moduleId}
            isAdmin={user.role === 'admin'}
            modules={serverModules.modules}
            error={serverModules.error}
            onReload={serverModules.reload}
            onNavigate={navigate}
          />
        ) : (
          <LibraryScreen
            guide={user.role === 'admin' && user.show_guide ? { phoneDone: user.app_installed, onHide: hideGuide } : null}
            libraryMode={user.library_mode}
            shelfId={route.shelfId}
            onShelfChange={handleShelfFilterChange}
            panel={layers.panel}
            onOpenPanel={openPanel}
            onClosePanel={closePanel}
            selecting={layers.selecting}
            onStartSelecting={startSelecting}
            onStopSelecting={stopSelecting}
            selectionSlot={selectionSlot}
            onOpenBook={navigateToBook}
            onEditBook={navigateToEdit}
            onPairDevice={navigateToPairing}
            onNavigate={navigate}
            notify={notify}
            dismissNotice={dismissNotice}
            onUnauthorized={handleUnauthorized}
          />
        )}
      </main>

      <Notice notice={notice} onDismiss={dismissNotice} />

      {layers.selecting && <div className="selection-slot" ref={setSelectionSlot} />}
    </div>
  );
}
