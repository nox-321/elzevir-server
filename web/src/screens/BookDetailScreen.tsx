import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ApiError, api, BOOK_STATUS_LIST, formatError, type Book, type BookDetail, type BookStatus, type ProbableDuplicate, type Share } from '../api';
import { deviceKey, deviceLabel } from '../backups';
import { BookHighlights } from '../components/BookHighlights';
import { BookReview } from '../components/BookReview';
import { BookCover } from '../components/BookCover';
import { ConfirmActions } from '../components/ConfirmActions';
import { BackIcon, ChevronIcon, DeviceCheckIcon, DeviceIcon, MoreIcon, PencilIcon, ReadingIcon, SearchIcon, ShareIcon, TrashIcon } from '../components/Icons';
import type { Notify } from '../components/Notice';
import { OfflineButton } from '../components/OfflineButton';
import { ProgressBar } from '../components/ProgressBar';
import { SendMenu } from '../components/SendMenu';
import { focusById } from '../focus';
import { formatAuthors, formatFileSize, formatLanguage, formatMoment, formatPercent, formatPublishedDate, formatSentAt, formatSeries, formatSighting } from '../format';
import { ShareDialog } from '../components/ShareDialog';
import { useTranslate } from '../i18n/useTranslate';
import { bookPath, PAIRING_PATH, readPath } from '../routes';
import { asksDevice, isFirstServed, SEND_LABELS, sendState, type SendChoice, type SendState } from '../sending';
import { givenTo, isReceived, trashConsequence, shareMessage, unshareConsequence } from '../sharing';
import { useBookDetail } from '../useBookDetail';

interface BookDetailScreenProps {
  bookId: number;
  onBack: () => void;
  onEdit: () => void;
  onEnrich: () => void;
  onTrashed: (book: Book) => void;
  onNavigate: (path: string) => void;
  notify: Notify;
  onUnauthorized: () => void;
}

const SEND_STYLES: Record<SendState, string> = { pending: ' btn-soft', present: '', absent: ' btn-primary' };

export function BookDetailScreen({ bookId, onBack, onEdit, onEnrich, onTrashed, onNavigate, notify, onUnauthorized }: BookDetailScreenProps) {
  const t = useTranslate();
  const { book, setBook, error: loadError, reload } = useBookDetail(bookId, onUnauthorized);
  const [error, setError] = useState<string | null>(null);
  const [actions, setActions] = useState<'closed' | 'open' | 'trash' | 'share'>('closed');
  const [choosing, setChoosing] = useState(false);
  const [trashing, setTrashing] = useState(false);
  const busyRef = useRef(false);

  /** Applique la modification tout de suite et la reprend si le serveur la refuse. */
  async function change(patch: Partial<Book>, previous: Partial<Book>, send: () => Promise<Book>): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true;
    setError(null);
    setBook((prev) => prev && { ...prev, ...patch });
    try {
      const updated = await send();
      setBook((prev) => prev && { ...prev, ...updated });
      return true;
    } catch (err) {
      setBook((prev) => prev && { ...prev, ...previous });
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
      return false;
    } finally {
      busyRef.current = false;
    }
  }

  function applySync(current: BookDetail, enabled: boolean, devices: SendChoice): Promise<boolean> {
    // Annuler pour une liseuse peut laisser le livre marqué pour une autre : seule la réponse le dit.
    const patch = enabled || devices === null ? { sync_enabled: enabled } : {};
    return change(patch, { sync_enabled: current.sync_enabled }, () => api.updateBookSync(current.id, enabled, devices));
  }

  async function handleSync(current: BookDetail, enabled: boolean, devices: SendChoice) {
    if (!(await applySync(current, enabled, devices))) return;
    if (enabled) rememberChoice(devices);
    notify('info', t(enabled ? 'device.marked' : 'device.unmarked'));
  }

  /** Depuis la ligne d'une liseuse : le menu, resté ouvert, montre le résultat ; il se referme sur une erreur. */
  async function handleDevice(current: BookDetail, enabled: boolean, device: number) {
    if (!(await applySync(current, enabled, [device]))) closeSending();
    else if (enabled) rememberChoice([device]);
  }

  function rememberChoice(devices: SendChoice) {
    setBook((prev) => prev && { ...prev, send_choice: devices && [...devices] });
  }

  function closeSending() {
    setChoosing(false);
    focusById('detail-send');
  }

  function handleStatus(current: Book, status: BookStatus) {
    void change({ status }, { status: current.status }, () => api.updateBookStatus(current.id, status));
  }

  async function handleShare(current: Book, share: Share) {
    closeActions();
    if (await change({}, {}, () => api.updateBookSharing(current.id, share))) {
      notify('info', shareMessage(current.title, share));
    }
  }

  async function handleTrash(current: Book) {
    setTrashing(true);
    setError(null);
    try {
      await api.deleteBook(current.id);
      onTrashed(current);
    } catch (err) {
      setTrashing(false);
      closeActions();
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    }
  }

  function follow(event: MouseEvent<HTMLAnchorElement>, duplicate: ProbableDuplicate | null) {
    if (!duplicate || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(bookPath(duplicate.id));
  }

  function closeActions() {
    setActions('closed');
    focusById('detail-more');
  }

  const authors = book && formatAuthors(book.authors);
  const series = book && formatSeries(book);
  const hasActions = book !== null && (book.can_share || book.can_delete);
  const trashDetail = book && trashConsequence(book);
  const sending = book ? sendState(book) : 'absent';
  const choice = book && asksDevice(book.send_devices) ? { devices: book.send_devices, choice: book.send_choice } : null;
  const receivedByTarget = choice !== null && book !== null && book.send_targets.some(({ received_at }) => received_at !== null);
  const percent = book?.progress ? Math.round(book.progress.percentage * 100) : null;

  return (
    <div
      className="detail"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && actions === 'open') closeActions();
      }}
    >
      <header className="detail-head">
        <button type="button" className="btn-plain" aria-label={t('detail.back')} onClick={onBack}>
          <BackIcon size={24} />
        </button>
        {hasActions && (
          <button
            type="button"
            id="detail-more"
            className="btn-plain"
            aria-label={t('detail.more')}
            aria-expanded={actions !== 'closed'}
            aria-controls="detail-actions"
            onClick={() => setActions(actions === 'closed' ? 'open' : 'closed')}
          >
            <MoreIcon size={24} />
          </button>
        )}
      </header>

      {hasActions && (
        <div id="detail-actions" className="detail-actions" hidden={actions === 'closed'}>
          {actions === 'trash' ? (
            <ConfirmActions
              question={t('detail.trashQuestion')}
              detail={trashDetail ? t(trashDetail) : undefined}
              confirmLabel={t('common.confirm')}
              busyLabel={t('common.deleting')}
              busy={trashing}
              onCancel={closeActions}
              onConfirm={() => void handleTrash(book)}
            />
          ) : (
            <>
              {book.can_share && (
                <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setActions('share')}>
                  <ShareIcon />
                  {t('book.share')}
                </button>
              )}
              {book.can_delete && (
                <button type="button" className="btn btn-danger" onClick={() => setActions('trash')}>
                  <TrashIcon />
                  {t('book.trash')}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {book && actions === 'share' && (
        <ShareDialog
          title={t('book.shareNamed', { title: book.title })}
          bookId={book.id}
          consequence={t(unshareConsequence(book))}
          onSubmit={(share) => void handleShare(book, share)}
          onClose={closeActions}
        />
      )}

      {loadError ? (
        <div className="load-error">
          <p className="form-error" role="alert">
            {loadError}
          </p>
          <button type="button" className="btn" onClick={reload}>
            {t('common.retry')}
          </button>
        </div>
      ) : !book || authors === null ? (
        <p className="muted">{t('book.loading')}</p>
      ) : (
        <div className="detail-body">
          <div className="detail-cover">
            <BookCover src={book.has_cover ? api.coverUrl(book) : null} title={book.title} authors={authors} format={book.format} />
          </div>

          <div className="detail-main">
            <div className="detail-title">
              <h1>{book.title}</h1>
              <p className="muted">{authors}</p>
              {series && <p className="detail-series">{series}</p>}
              {(isReceived(book) || book.shared) && (
                <p className="detail-shared">
                  <ShareIcon />
                  <span>{isReceived(book) ? t('detail.received') : givenTo(book)}</span>
                </p>
              )}
            </div>

            {book.progress && percent !== null && (
              <div className="detail-progress">
                <ProgressBar fraction={percent / 100} />
                <p>
                  <span>{t('detail.progress', { percent: formatPercent(percent), device: book.progress.device })}</span>
                  <span>{formatMoment(book.progress.updated_at)}</span>
                </p>
              </div>
            )}

            <a className="btn detail-read-btn" href={readPath(book.id)}>
              <ReadingIcon size={20} />
              {t('book.read')}
            </a>
            <OfflineButton book={book} />

            <div className="detail-sync">
              <button
                type="button"
                id="detail-send"
                className={`btn detail-sync-btn${SEND_STYLES[choice ? 'absent' : sending]}`}
                aria-haspopup={choice ? 'dialog' : undefined}
                aria-expanded={choice ? choosing : undefined}
                onClick={() => (choice ? setChoosing(true) : void handleSync(book, !book.sync_enabled, null))}
              >
                <DeviceIcon size={20} />
                {t(choice ? 'device.send' : SEND_LABELS[sending])}
                {choice && <ChevronIcon className="detail-sync-chevron" />}
              </button>
              {choice && choosing && (
                <SendMenu
                  {...choice}
                  label={t('send.named', { title: book.title })}
                  anchorId="detail-send"
                  book={book}
                  onDevice={(enabled, id) => handleDevice(book, enabled, id)}
                  onSubmit={(devices) => {
                    closeSending();
                    void handleSync(book, true, devices);
                  }}
                  onCancelAll={
                    isFirstServed(book)
                      ? () => {
                          closeSending();
                          void handleSync(book, false, null);
                        }
                      : undefined
                  }
                  onClose={closeSending}
                />
              )}
              {!choice && <p>{t(`detail.sendHint.${sending}`)}</p>}
              {!book.has_device && (
                <div className="detail-no-device">
                  <p>{t('device.unknownHint')}</p>
                  <button type="button" className="btn" onClick={() => onNavigate(PAIRING_PATH)}>
                    {t('pairing.title')}
                  </button>
                </div>
              )}
              {book.sent_at && !receivedByTarget && <p>{formatSentAt(book.sent_at)}</p>}
              {book.devices.map((sighting) => (
                <p key={deviceKey(sighting)} className="detail-seen">
                  <DeviceCheckIcon />
                  <span>{formatSighting({ device: deviceLabel(sighting, book.devices), seen_at: sighting.seen_at })}</span>
                </p>
              ))}
            </div>

            <div className="detail-buttons">
              <div className="select-btn">
                <select
                  aria-label={t('detail.status')}
                  value={book.status}
                  onChange={(event) => handleStatus(book, event.target.value as BookStatus)}
                >
                  {BOOK_STATUS_LIST.map((status) => (
                    <option key={status} value={status}>
                      {t(`status.${status}`)}
                    </option>
                  ))}
                </select>
                <ChevronIcon />
              </div>
              {book.can_edit && (
                <>
                  <button type="button" className="btn" onClick={onEdit}>
                    <PencilIcon />
                    {t('book.edit')}
                  </button>
                  {book.format === 'epub' && (
                    <button type="button" className="btn detail-enrich-btn" onClick={onEnrich}>
                      <SearchIcon />
                      {t('book.enrich')}
                    </button>
                  )}
                </>
              )}
            </div>
            {!book.details_in_file && <p className="muted">{t('detail.fileNotUpdated')}</p>}
            {book.probable_duplicate && (
              <p className="muted">
                {t('detail.duplicate')}{' '}
                <a href={bookPath(book.probable_duplicate.id)} onClick={(event) => follow(event, book.probable_duplicate)}>
                  {book.probable_duplicate.title}
                </a>
              </p>
            )}

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <dl className="detail-list">
              {book.tags.length > 0 && (
                <DetailRow label={t('field.tags')}>
                  <span className="tag-list">
                    {book.tags.map((tag) => (
                      <span key={tag} className="tag">
                        {tag}
                      </span>
                    ))}
                  </span>
                </DetailRow>
              )}
              <DetailRow label={t('detail.shelves')}>
                {book.shelves.length > 0 ? book.shelves.map((shelf) => shelf.name).join(', ') : t('detail.noShelf')}
              </DetailRow>
              <DetailRow label={t('detail.language')}>{book.language ? formatLanguage(book.language) : t('detail.noLanguage')}</DetailRow>
              {book.publisher && <DetailRow label={t('detail.publisher')}>{book.publisher}</DetailRow>}
              {book.published_date && <DetailRow label={t('detail.published')}>{formatPublishedDate(book.published_date)}</DetailRow>}
              {book.isbn && <DetailRow label={t('detail.isbn')}>{book.isbn}</DetailRow>}
              {book.reading_direction && (
                <DetailRow label={t('detail.direction')}>{t(`detail.direction.${book.reading_direction}`)}</DetailRow>
              )}
            </dl>

            <details className="detail-file">
              <summary>
                {t('detail.file')}
                <ChevronIcon />
              </summary>
              <dl className="detail-list">
                <DetailRow label={t('detail.format')}>{t(`format.${book.format}`)}</DetailRow>
                <DetailRow label={t('detail.fileSize')}>{formatFileSize(book.file_size)}</DetailRow>
                <DetailRow label={t('detail.md5')}>
                  <code>{book.file_hash_md5}</code>
                </DetailRow>
                {book.hashes
                  .filter((hash) => hash.hash_md5 !== book.file_hash_md5)
                  .map((hash) => (
                    <DetailRow key={hash.hash_md5} label={t('detail.oldMd5')}>
                      <code>{hash.hash_md5}</code>
                    </DetailRow>
                  ))}
              </dl>
            </details>

            {book.description && (
              <section className="detail-description">
                <h2>{t('detail.description')}</h2>
                <p>{book.description}</p>
              </section>
            )}

            <BookReview
              key={book.id}
              book={book}
              onChange={(review) => setBook((prev) => prev && { ...prev, ...review })}
              notify={notify}
              onUnauthorized={onUnauthorized}
            />

            <BookHighlights bookId={book.id} onNavigate={onNavigate} />
          </div>
        </div>
      )}
    </div>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="detail-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
