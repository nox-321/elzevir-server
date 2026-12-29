import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { BOOK_STATUS_LIST, type BookStatus, type ListedBook, type ShelfSummary } from '../api';
import { BackIcon, CheckIcon, DeviceIcon, DownloadIcon, LibraryIcon, PencilIcon, ReadingIcon, ShareIcon, ShelfIcon, TrashIcon } from './Icons';
import { useTranslate } from '../i18n/useTranslate';
import { canKeep, dropBook, getOffline, keepBook, subscribeToOffline } from '../offline/books';
import { readPath } from '../routes';
import { asksDevice, SEND_LABELS, sendState, type SendChoice, type SendOptions } from '../sending';
import { trashConsequence } from '../sharing';
import { ShelfCreateForm } from './ShelfCreateForm';

export interface BookMenuActions {
  onSync: (enabled: boolean, devices: SendChoice) => void;
  onStatus: (status: BookStatus) => void;
  onToggleShelf: (shelf: ShelfSummary, isMember: boolean) => void;
  onCreateShelf: (name: string) => void;
  onEdit: () => void;
  onShare: () => void;
  onTrash: () => void;
}

interface BookMenuProps extends BookMenuActions {
  book: ListedBook;
  /** Remplace ce menu par celui des liseuses, quand il y a le choix. */
  onChooseDevices: () => void;
  sending: SendOptions;
  shelves: readonly ShelfSummary[];
  /** Déplacements possibles dans l'étagère affichée ; `null` quand l'ordre n'est pas modifiable. */
  move: { canMoveUp: boolean; canMoveDown: boolean; onMove: (direction: -1 | 1) => void } | null;
  /** Ferme le menu ; le focus revient au « ⋯ » sauf si l'appui vise un autre « ⋯ ». */
  onClose: (restoreFocus: boolean) => void;
}

type View = 'main' | 'status' | 'shelves' | 'trash';

const TRIGGER_SELECTOR = '.book-menu-trigger';

/** Avale le clic qui termine l'appui à l'extérieur : fermer le menu ne doit pas ouvrir le livre d'à côté. */
function swallowNextClick() {
  function swallow(event: Event) {
    event.preventDefault();
    event.stopPropagation();
    stop();
  }
  function stop() {
    window.removeEventListener('click', swallow, true);
  }
  window.addEventListener('click', swallow, true);
  window.setTimeout(stop, 300);
}

/** Menu « ⋯ » dans la page : à la place de la couverture (grille) ou sous la ligne (liste). */
export function BookMenu({ book, sending, shelves, move, onClose, onChooseDevices, ...actions }: BookMenuProps) {
  const t = useTranslate();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<View>('main');
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const menu = menuRef.current;
    menu?.querySelector<HTMLElement>('button, input')?.focus({ preventScroll: true });
    menu?.scrollIntoView({ block: 'nearest' });
  }, [view]);

  useEffect(() => {
    // `pointerup` et non `pointerdown` : un défilement (qui finit en `pointercancel`) laisse le menu ouvert.
    function handlePointerUp(event: PointerEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || event.button !== 0 || menuRef.current?.contains(target)) return;
      // Le « ⋯ » de ce livre referme lui-même son menu, celui d'un autre livre ouvre le sien.
      if (target.closest(TRIGGER_SELECTOR)) return;
      swallowNextClick();
      closeRef.current(true);
    }
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') closeRef.current(true);
    }
    document.addEventListener('pointerup', handlePointerUp, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerup', handlePointerUp, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  function handleArrows(event: KeyboardEvent<HTMLDivElement>) {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    const targets: Record<string, number> = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    };
    const target = targets[event.key];
    if (target === undefined) return;
    event.preventDefault();
    items[target]?.focus();
  }

  const isKept = useSyncExternalStore(subscribeToOffline, getOffline).books.some(({ id }) => id === book.id);
  function toggleOffline() {
    void (isKept ? dropBook(book.id) : keepBook(book));
    onClose(true);
  }

  const back = (
    <button type="button" role="menuitem" className="menu-item menu-item--back" onClick={() => setView('main')}>
      <BackIcon />
      {t('common.back')}
    </button>
  );

  if (view === 'trash') {
    const consequence = trashConsequence(book);
    return (
      <div
        ref={menuRef}
        className="book-menu"
        role="group"
        aria-label={t('book.trashNamed', { title: book.title })}
      >
        <p className="menu-question">{t('book.trashQuestion')}</p>
        {consequence && <p className="menu-detail">{t(consequence)}</p>}
        <button type="button" className="menu-item" onClick={() => setView('main')}>
          {t('common.cancel')}
        </button>
        <button type="button" className="menu-item menu-item--danger" onClick={actions.onTrash}>
          <TrashIcon />
          {t('common.confirm')}
        </button>
      </div>
    );
  }

  if (view === 'shelves' && shelves.length === 0) {
    return (
      <div ref={menuRef} className="book-menu" role="group" aria-label={t('book.shelvesNamed', { title: book.title })}>
        <button type="button" className="menu-item menu-item--back" onClick={() => setView('main')}>
          <BackIcon />
          {t('common.back')}
        </button>
        <ShelfCreateForm submitLabel={t('shelves.createAndAdd')} onSubmit={actions.onCreateShelf} />
      </div>
    );
  }

  const labelKey = view === 'status' ? 'book.statusNamed' : view === 'shelves' ? 'book.shelvesNamed' : 'book.menuNamed';

  return (
    <div ref={menuRef} className="book-menu" role="menu" aria-label={t(labelKey, { title: book.title })} onKeyDown={handleArrows}>
      {view === 'main' && (
        <>
          <button
            type="button"
            role="menuitem"
            className="menu-item menu-item--main"
            aria-haspopup={asksDevice(sending.devices) ? 'dialog' : undefined}
            onClick={() => (asksDevice(sending.devices) ? onChooseDevices() : actions.onSync(!book.sync_enabled, null))}
          >
            <DeviceIcon />
            {t(asksDevice(sending.devices) ? 'device.send' : SEND_LABELS[sendState(book)])}
          </button>
          <a role="menuitem" className="menu-item" href={readPath(book.id)}>
            <ReadingIcon />
            {t('book.read')}
          </a>
          {canKeep && (
            <button type="button" role="menuitem" className="menu-item" onClick={toggleOffline}>
              <DownloadIcon />
              {t(isKept ? 'offline.remove' : 'offline.keep')}
            </button>
          )}
          <button type="button" role="menuitem" className="menu-item" onClick={() => setView('status')}>
            <LibraryIcon />
            {t('book.changeStatus')}
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => setView('shelves')}>
            <ShelfIcon size={18} />
            {t('detail.shelves')}
          </button>
          {book.can_edit && (
            <button type="button" role="menuitem" className="menu-item" onClick={actions.onEdit}>
              <PencilIcon />
              {t('book.edit')}
            </button>
          )}
          {book.can_share && (
            <button type="button" role="menuitem" className="menu-item" aria-haspopup="dialog" onClick={actions.onShare}>
              <ShareIcon />
              {t('book.share')}
            </button>
          )}
          {book.can_delete && (
            <button type="button" role="menuitem" className="menu-item" onClick={() => setView('trash')}>
              <TrashIcon />
              {t('book.trash')}
            </button>
          )}
          {move && (
            <>
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                aria-disabled={!move.canMoveUp}
                onClick={() => move.canMoveUp && move.onMove(-1)}
              >
                {t('book.moveUp')}
              </button>
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                aria-disabled={!move.canMoveDown}
                onClick={() => move.canMoveDown && move.onMove(1)}
              >
                {t('book.moveDown')}
              </button>
            </>
          )}
        </>
      )}

      {view === 'status' && (
        <>
          {back}
          {BOOK_STATUS_LIST.map((status) => (
            <button
              key={status}
              type="button"
              role="menuitemradio"
              aria-checked={book.status === status}
              className="menu-item"
              onClick={() => actions.onStatus(status)}
            >
              <CheckIcon className="menu-check" />
              {t(`status.${status}`)}
            </button>
          ))}
        </>
      )}

      {view === 'shelves' && (
        <>
          {back}
          {shelves.map((shelf) => {
            const isMember = book.shelves.some((ref) => ref.id === shelf.id);
            return (
              <button
                key={shelf.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={isMember}
                className="menu-item"
                onClick={() => actions.onToggleShelf(shelf, isMember)}
              >
                <CheckIcon className="menu-check" />
                <span className="menu-item-text">{shelf.name}</span>
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}
