import { useEffect, useState, type ReactNode } from 'react';
import { BOOK_STATUS_LIST, type ShelfSummary } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { concernedBooks, type BulkAction, type Selection } from '../selection';
import { asksDevice, type SendChoice, type SendOptions } from '../sending';
import { focusById } from '../focus';
import { trashConsequence, unshareConsequence } from '../sharing';
import { DeviceIcon, LibraryIcon, ShareIcon, ShelfIcon, TrashIcon } from './Icons';
import { SendMenu } from './SendMenu';
import { ShelfCreateForm } from './ShelfCreateForm';

interface SelectionBarProps {
  selection: Selection;
  sending: SendOptions;
  /** Faux dans la bibliothèque commune : il n'y a rien à partager. */
  sharing: boolean;
  shelves: readonly ShelfSummary[];
  /** Action en cours : nombre de livres traités. */
  running: { processed: number; total: number } | null;
  /** Compte rendu d'un échec partiel. */
  failure: ReactNode;
  onRun: (action: BulkAction) => void;
  /** Crée la première étagère puis y range la sélection. */
  onCreateShelf: (name: string) => void;
}

type Panel = 'sync' | 'status' | 'shelf' | 'share' | 'unshare' | 'trash';

const PANELS = [
  { panel: 'sync', label: 'selection.device', Icon: DeviceIcon },
  { panel: 'status', label: 'selection.status', Icon: LibraryIcon },
  { panel: 'shelf', label: 'selection.shelf', Icon: ShelfIcon },
  { panel: 'share', label: 'selection.share', Icon: ShareIcon },
  { panel: 'trash', label: 'selection.trash', Icon: TrashIcon },
] as const;

/** Conséquences possibles d'une mise à la corbeille, et leur version pour plusieurs livres. */
const BULK_CONSEQUENCES = [
  ['sharing.trashCommon', 'selection.trashCommon'],
  ['sharing.trashHidden', 'selection.trashHidden'],
  ['sharing.trashStays', 'selection.trashStays'],
] as const;

/** Remplace la navigation pendant la sélection. Les choix s'ouvrent au-dessus de la barre (ou dessous, en colonne). */
export function SelectionBar({ selection, sending, sharing, shelves, running, failure, onRun, onCreateShelf }: SelectionBarProps) {
  const t = useTranslate();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [addToShelf, setAddToShelf] = useState(true);
  const locked = running !== null || selection.size === 0;
  const books = [...selection.values()];
  const shareable = concernedBooks({ kind: 'share', shared: true }, books);
  const unshareable = concernedBooks({ kind: 'share', shared: false }, books);
  const deletable = concernedBooks({ kind: 'trash' }, books);
  /** Livres d'un autre compte, laissés de côté par le partage et la suppression. */
  const skippedCount = selection.size - (panel === 'trash' ? deletable.length : shareable.length + unshareable.length);
  const hidden: Partial<Record<Panel, boolean>> = {
    share: !sharing || (selection.size > 0 && shareable.length + unshareable.length === 0),
    unshare: unshareable.length === 0,
    trash: selection.size > 0 && deletable.length === 0,
  };
  const openPanel = locked || panel === null || hidden[panel] ? null : panel;
  const openButton = openPanel === 'unshare' ? 'share' : openPanel;
  /** Avec plusieurs liseuses, leur menu remplace les choix de la barre. */
  const choosingDevices = openPanel === 'sync' && asksDevice(sending.devices);
  const barPanel = choosingDevices ? null : openPanel;
  const syncing = books.some((book) => book.sync_enabled);

  // Échap referme d'abord les choix ; en capture, avant que l'écran ne quitte la sélection.
  useEffect(() => {
    if (barPanel === null) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setPanel(null);
      document.getElementById(`selection-${openButton}`)?.focus();
    }
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [barPanel, openButton]);

  const consequences = new Set(deletable.map(trashConsequence));
  const [onlyConsequence] = consequences;
  const trashDetails =
    deletable.length === 1
      ? onlyConsequence
        ? [onlyConsequence]
        : []
      : BULK_CONSEQUENCES.filter(([consequence]) => consequences.has(consequence)).map(([, detail]) => detail);
  const [onlyUnshared] = unshareable;
  const skipped = skippedCount > 0 && (
    <p className="selection-detail">{t('selection.skipped', { count: skippedCount })}</p>
  );

  const syncAction = (enabled: boolean, devices: SendChoice): BulkAction => ({ kind: 'sync', enabled, devices, known: sending.devices });

  function run(action: BulkAction) {
    setPanel(null);
    onRun(action);
  }

  return (
    <div className="selection-bar">
      <nav className="main-nav" aria-label={t('selection.actions')}>
        <span className="main-nav-brand" aria-hidden="true">
          Elzevir
        </span>
        {PANELS.filter(({ panel: target }) => !hidden[target]).map(({ panel: target, label, Icon }) => (
          <button
            key={target}
            id={`selection-${target}`}
            type="button"
            className="main-nav-link main-nav-link--action"
            aria-expanded={openButton === target}
            aria-controls={target === 'sync' && asksDevice(sending.devices) ? undefined : 'selection-panel'}
            aria-haspopup={target === 'sync' && asksDevice(sending.devices) ? 'dialog' : undefined}
            disabled={locked}
            onClick={() => setPanel(openButton === target ? null : target)}
          >
            <span className="main-nav-icon">
              <Icon size={22} />
            </span>
            {t(label)}
          </button>
        ))}
      </nav>

      <div id="selection-panel" className="selection-panel" hidden={!running && !barPanel && !failure}>
        {running && (
          <p className="selection-progress">
            {t('selection.progress', { done: running.processed, total: running.total })}
          </p>
        )}
        {!running && !barPanel && failure}

        {barPanel === 'sync' && (
          <>
            {books.some((book) => !book.sync_enabled) && (
              <button type="button" className="btn" onClick={() => run(syncAction(true, null))}>
                {t('device.send')}
              </button>
            )}
            {syncing && (
              <button type="button" className="btn" onClick={() => run(syncAction(false, null))}>
                {t('device.cancel')}
              </button>
            )}
          </>
        )}

        {openPanel === 'status' &&
          BOOK_STATUS_LIST.map((status) => (
            <button key={status} type="button" className="btn" onClick={() => run({ kind: 'status', status })}>
              {t(`status.${status}`)}
            </button>
          ))}

        {openPanel === 'shelf' &&
          (shelves.length === 0 ? (
            <ShelfCreateForm
              submitLabel={t('shelves.createAndAdd')}
              onSubmit={(name) => {
                setPanel(null);
                onCreateShelf(name);
              }}
            />
          ) : (
            <>
              <div className="segmented" role="group" aria-label={t('selection.shelfAction')}>
                <button
                  type="button"
                  className="segmented-btn"
                  aria-pressed={addToShelf}
                  onClick={() => setAddToShelf(true)}
                >
                  {t('selection.addTo')}
                </button>
                <button
                  type="button"
                  className="segmented-btn"
                  aria-pressed={!addToShelf}
                  onClick={() => setAddToShelf(false)}
                >
                  {t('selection.removeFrom')}
                </button>
              </div>
              <div className="selection-shelves">
                {shelves.map((shelf) => (
                  <button
                    key={shelf.id}
                    type="button"
                    className="btn"
                    aria-label={t(addToShelf ? 'selection.addToNamed' : 'selection.removeFromNamed', { shelf: shelf.name })}
                    onClick={() => run({ kind: 'shelf', shelf, add: addToShelf })}
                  >
                    <span className="selection-shelf-name">{shelf.name}</span>
                  </button>
                ))}
              </div>
            </>
          ))}

        {openPanel === 'share' && (
          <>
            {shareable.length > 0 && (
              <button type="button" className="btn" onClick={() => run({ kind: 'share', shared: true })}>
                {t('selection.shareCount', { count: shareable.length })}
              </button>
            )}
            {unshareable.length > 0 && (
              <button type="button" className="btn" onClick={() => setPanel('unshare')}>
                {t('selection.unshareCount', { count: unshareable.length })}
              </button>
            )}
            {skipped}
          </>
        )}

        {openPanel === 'unshare' && (
          <>
            <p className="selection-question">{t('selection.unshareQuestion', { count: unshareable.length })}</p>
            <p className="selection-detail">
              {t(
                unshareable.length === 1 && onlyUnshared ? unshareConsequence(onlyUnshared) : 'selection.unshareHidden',
              )}
            </p>
            <button type="button" className="btn" onClick={() => setPanel('share')}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-danger-confirm"
              onClick={() => run({ kind: 'share', shared: false })}
            >
              {t('common.confirm')}
            </button>
          </>
        )}

        {openPanel === 'trash' && (
          <>
            <p className="selection-question">{t('selection.trashQuestion', { count: deletable.length })}</p>
            {trashDetails.map((detail) => (
              <p key={detail} className="selection-detail">
                {t(detail)}
              </p>
            ))}
            {skipped}
            <button type="button" className="btn" onClick={() => setPanel(null)}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-danger-confirm" onClick={() => run({ kind: 'trash' })}>
              {t('common.confirm')}
            </button>
          </>
        )}
      </div>

      {choosingDevices && (
        <SendMenu
          {...sending}
          label={t('device.send')}
          anchorId="selection-sync"
          book={null}
          onDevice={(enabled, id) => run(syncAction(enabled, [id]))}
          onSubmit={(devices) => run(syncAction(true, devices))}
          onCancelAll={syncing ? () => run(syncAction(false, null)) : undefined}
          onClose={() => {
            setPanel(null);
            focusById('selection-sync');
          }}
        />
      )}
    </div>
  );
}
