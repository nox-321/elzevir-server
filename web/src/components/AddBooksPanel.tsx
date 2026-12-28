import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { uploadFraction, uploadLabel, type UploadItem } from '../uploads';
import { PlusIcon } from './Icons';
import { ProgressBar } from './ProgressBar';

interface AddBooksPanelProps {
  items: readonly UploadItem[];
  onAddFiles: (files: readonly File[]) => void;
  onOpenBook: (bookId: number) => void;
}

export function AddBooksPanel({ items, onAddFiles, onOpenBook }: AddBooksPanelProps) {
  const t = useTranslate();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    // Copie avant la remise à zéro, qui vide la `FileList`.
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    onAddFiles(files);
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(true);
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    onAddFiles(Array.from(event.dataTransfer.files));
  }

  return (
    <div className="add-books" onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
      <section className={`dropzone${dragging ? ' dropzone--active' : ''}`} aria-label={t('uploads.dropzone')}>
        <PlusIcon size={34} />
        <p>{t('uploads.accepted')}</p>
        <p className="dropzone-hint">{t('uploads.dropHint')}</p>
        <input
          ref={inputRef}
          type="file"
          accept=".epub,.cbz,application/epub+zip,application/vnd.comicbook+zip"
          multiple
          hidden
          onChange={handleChange}
        />
        <button type="button" className="btn btn-primary" onClick={() => inputRef.current?.click()}>
          {t('uploads.choose')}
        </button>
      </section>

      {items.length > 0 && (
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
      )}
    </div>
  );
}
