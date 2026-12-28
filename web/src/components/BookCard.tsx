import type { ComponentType } from 'react';
import { api, type BookStatus, type ListedBook, type ShelfSummary } from '../api';
import { formatAuthors, formatPercent, formatSentAt, formatSeries, formatStatus } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { isFirstServed, pendingLabel, type SendOptions } from '../sending';
import { isReceived } from '../sharing';
import { useLongPress } from '../useLongPress';
import { BookCover } from './BookCover';
import { BookMenu, type BookMenuActions } from './BookMenu';
import {
  ArchivedIcon,
  CheckIcon,
  DeviceCheckIcon,
  DeviceIcon,
  MoreIcon,
  ReadIcon,
  ReadingIcon,
  StarIcon,
  ToReadIcon,
  type IconProps,
} from './Icons';
import { ProgressBar } from './ProgressBar';
import { SendMenu } from './SendMenu';

export type ViewMode = 'grid' | 'list';

const STATUS_ICONS: Record<BookStatus, ComponentType<IconProps>> = {
  to_read: ToReadIcon,
  reading: ReadingIcon,
  read: ReadIcon,
  archived: ArchivedIcon,
};

interface BookCardProps extends BookMenuActions {
  book: ListedBook;
  sending: SendOptions;
  view: ViewMode;
  shelves: readonly ShelfSummary[];
  menuOpen: boolean;
  /** Menu des liseuses, ouvert depuis le « ⋯ ». */
  sendMenuOpen: boolean;
  /** `null` hors sélection multiple. */
  selected: boolean | null;
  move: Parameters<typeof BookMenu>[0]['move'];
  onOpen: () => void;
  onToggleMenu: () => void;
  onCloseMenu: (restoreFocus: boolean) => void;
  onChooseDevices: () => void;
  onCloseSendMenu: () => void;
  /** Envoi ou annulation depuis la ligne d'une liseuse : le menu reste ouvert. */
  onSyncDevice: (enabled: boolean, device: number) => Promise<void>;
  /** Appui sur la couverture en sélection. */
  onToggleSelected: () => void;
  /** Appui long sur la couverture, hors sélection. */
  onStartSelection: () => void;
}

export function menuTriggerId(bookId: number): string {
  return `book-menu-${bookId}`;
}

export function BookCard({
  book,
  sending,
  view,
  shelves,
  menuOpen,
  sendMenuOpen,
  selected,
  move,
  onOpen,
  onToggleMenu,
  onCloseMenu,
  onChooseDevices,
  onCloseSendMenu,
  onSyncDevice,
  onToggleSelected,
  onStartSelection,
  ...actions
}: BookCardProps) {
  const t = useTranslate();
  const selecting = selected !== null;
  const coverPress = useLongPress(selecting ? null : onStartSelection, 'mouse');
  const triggerPress = useLongPress(() => actions.onSync(!book.sync_enabled, book.sync_enabled ? null : sending.choice), 'never');
  const authors = formatAuthors(book.authors);
  const series = formatSeries(book);
  const StatusIcon = STATUS_ICONS[book.status];
  const percent = book.progress ? Math.round(book.progress.percentage * 100) : null;

  const menu = menuOpen && !selecting && (
    <BookMenu
      book={book}
      sending={sending}
      shelves={shelves}
      move={move}
      onClose={onCloseMenu}
      onChooseDevices={onChooseDevices}
      {...actions}
    />
  );
  const text = (
    <>
      <span className="book-title">{book.title}</span>
      <span className="book-authors">{authors}</span>
    </>
  );

  const rating = book.rating !== null && (
    <span className="book-rating" role="img" aria-label={t('review.stars', { count: book.rating })}>
      <StarIcon size={14} />
      {book.rating}
    </span>
  );

  const trigger = !selecting && (
    <button
      type="button"
      id={menuTriggerId(book.id)}
      className="book-menu-trigger"
      aria-label={t('book.menuNamed', { title: book.title })}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      {...triggerPress}
      onClick={onToggleMenu}
    >
      <MoreIcon size={20} />
    </button>
  );

  return (
    <li className={`book-card book-card--${view}${selected ? ' book-card--selected' : ''}`}>
      {view === 'grid' && menu ? (
        <div className="book-visual">{menu}</div>
      ) : (
        <div className="book-visual">
          {/* Le même bouton sert dans les deux modes : l'appui long qui ouvre la sélection peut ainsi avaler son clic.
              En sélection, sa surface s'étend à toute la carte. */}
          <button
            type="button"
            className="book-cover-btn"
            aria-label={t(selecting ? 'book.selectNamed' : 'book.openNamed', { title: book.title })}
            aria-pressed={selecting ? selected : undefined}
            {...coverPress}
            onClick={selecting ? onToggleSelected : onOpen}
          >
            <BookCover
              src={book.has_cover ? api.coverUrl(book) : null}
              title={book.title}
              authors={authors}
              format={book.format}
              compact={view === 'list'}
              lazy
            />
          </button>
          {selecting && (
            <span className="book-check" aria-hidden="true">
              {selected && <CheckIcon />}
            </span>
          )}
          {book.sync_enabled && (
            <span className="book-marked" role="img" aria-label={pendingLabel(book, sending.devices)}>
              <DeviceIcon />
            </span>
          )}
          {view === 'grid' && (
            <>
              {book.on_device && (
                <span
                  className={`book-marked book-marked--sent${book.sync_enabled ? ' book-marked--below' : ''}`}
                  role="img"
                  aria-label={t('device.onDevice')}
                >
                  <DeviceCheckIcon />
                </span>
              )}
              {!selecting && book.series_index !== null && (
                <span className="book-volume" role="img" aria-label={t('book.volume', { index: book.series_index })}>
                  {t('book.volumeShort', { index: book.series_index })}
                </span>
              )}
              {isReceived(book) && (
                <span className={`book-shared${book.series ? ' book-shared--raised' : ''}`}>{t('book.received')}</span>
              )}
              {book.series && <span className="book-band">{book.series}</span>}
            </>
          )}
        </div>
      )}

      <div className="book-foot">
        <div className="book-meta">
          {selecting ? (
            <div className="book-title-btn">{text}</div>
          ) : (
            <button type="button" className="book-title-btn" onClick={onOpen}>
              {text}
            </button>
          )}
          {view === 'list' && (
            <>
              {series && <p className="book-series">{series}</p>}
              <div className="book-tags">
                <span className={`status-badge status-badge--${book.status}`}>{t(`status.${book.status}`)}</span>
                {rating}
                {book.on_device && (
                  <span className="shelf-tag device-tag">
                    <DeviceCheckIcon size={14} />
                    {t('device.onDevice')}
                  </span>
                )}
                {isReceived(book) && <span className="shelf-tag shared-tag">{t('book.received')}</span>}
                {book.shelves.map((ref) => (
                  <span key={ref.id} className="shelf-tag">
                    {ref.name}
                  </span>
                ))}
              </div>
              {percent !== null && <ProgressBar fraction={percent / 100} label={t('book.readPercent', { percent: formatPercent(percent) })} />}
              {book.sent_at && <p className="book-sent">{formatSentAt(book.sent_at)}</p>}
            </>
          )}
        </div>
        {view === 'list' && trigger}
      </div>

      {view === 'grid' && (
        <div className="book-status-row">
          <span className={`book-status book-status--${book.status}`}>
            <StatusIcon />
            {formatStatus(book.status, book.progress)}
          </span>
          {rating}
          {trigger}
        </div>
      )}

      {view === 'list' && menu}
      {sendMenuOpen && !selecting && (
        <SendMenu
          {...sending}
          label={t('send.named', { title: book.title })}
          anchorId={menuTriggerId(book.id)}
          book={book}
          onDevice={onSyncDevice}
          onSubmit={(devices) => {
            onCloseSendMenu();
            actions.onSync(true, devices);
          }}
          onCancelAll={
            isFirstServed(book)
              ? () => {
                  onCloseSendMenu();
                  actions.onSync(false, null);
                }
              : undefined
          }
          onClose={onCloseSendMenu}
        />
      )}
    </li>
  );
}
