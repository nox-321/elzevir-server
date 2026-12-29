import { useTranslate } from '../i18n/useTranslate';
import { uploadFraction, uploadLabel, type UploadItem } from '../uploads';
import { ProgressBar } from './ProgressBar';

/** Fichiers envoyés, avec leur avancement. */
export function UploadList({ items, onOpenBook }: { items: readonly UploadItem[]; onOpenBook: (bookId: number) => void }) {
  const t = useTranslate();
  return (
    <ul className="card upload-list" aria-label={t('uploads.list')}>
      {items.map(({ id, fileName, state }) => {
        const bookId = state.kind === 'done' || state.kind === 'error' ? state.bookId : null;
        return (
          <li key={id} className="upload-item">
            <div className="upload-row">
              <span className="upload-name">{fileName}</span>
              <span className={`upload-state${state.kind === 'error' ? ' upload-state--error' : ''}`}>
                {uploadLabel(state)}
              </span>
            </div>
            <ProgressBar fraction={uploadFraction(state)} />
            {state.kind === 'done' && state.duplicate && <p className="upload-duplicate">{t('uploads.duplicate', { title: state.duplicate.title })}</p>}
            {bookId !== null && (
              <button
                type="button"
                className="btn-link"
                aria-label={t('book.openNamed', { title: fileName })}
                onClick={() => onOpenBook(bookId)}
              >
                {t('book.open')}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
