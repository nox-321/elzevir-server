import { useState, type FormEvent } from 'react';
import { ApiError, api, formatError, type Book, type BookDetail } from '../api';
import { parseBookForm, toBookForm, type AuthorDraft, type BookForm } from '../bookForm';
import { BackIcon, PlusIcon } from '../components/Icons';
import { TagsInput } from '../components/TagsInput';
import { focusById } from '../focus';
import { useTranslate } from '../i18n/useTranslate';
import { useBookDetail } from '../useBookDetail';
import { useKnownTags } from '../useKnownTags';

interface BookEditScreenProps {
  bookId: number;
  onCancel: () => void;
  onSaved: (book: Book) => void;
  onUnauthorized: () => void;
}

export function BookEditScreen({ bookId, onCancel, onSaved, onUnauthorized }: BookEditScreenProps) {
  const t = useTranslate();
  const { book, error, reload } = useBookDetail(bookId, onUnauthorized);

  return (
    <div className="edit">
      <header className="edit-head">
        <button type="button" className="btn-plain" aria-label={t('edit.leave')} onClick={onCancel}>
          <BackIcon size={24} />
        </button>
        <h1>{t('book.edit')}</h1>
      </header>

      {error ? (
        <div className="load-error">
          <p className="form-error" role="alert">
            {error}
          </p>
          <button type="button" className="btn" onClick={reload}>
            {t('common.retry')}
          </button>
        </div>
      ) : book && !book.can_edit ? (
        <p className="muted">{t('detail.received')}</p>
      ) : book ? (
        <EditForm key={book.id} book={book} onCancel={onCancel} onSaved={onSaved} onUnauthorized={onUnauthorized} />
      ) : (
        <p className="muted">{t('book.loading')}</p>
      )}
    </div>
  );
}

type TextField = Exclude<keyof BookForm, 'authors' | 'tags'>;

function EditForm({ book, onCancel, onSaved, onUnauthorized }: Omit<BookEditScreenProps, 'bookId'> & { book: BookDetail }) {
  const t = useTranslate();
  const [form, setForm] = useState<BookForm>(() => toBookForm(book));
  const known = useKnownTags();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Attributs communs aux champs de texte. */
  function field(key: TextField) {
    return {
      id: `edit-${key}`,
      value: form[key],
      onChange: (event: { target: { value: string } }) => {
        const { value } = event.target;
        setForm((prev) => ({ ...prev, [key]: value }));
      },
    };
  }

  function updateAuthor(index: number, patch: Partial<AuthorDraft>) {
    setForm((prev) => ({
      ...prev,
      authors: prev.authors.map((author, i) => (i === index ? { ...author, ...patch } : author)),
    }));
  }

  function addAuthor() {
    focusById(`edit-author-${form.authors.length}`);
    setForm((prev) => ({ ...prev, authors: [...prev.authors, { name: '', file_as: '' }] }));
  }

  function removeAuthor(index: number) {
    focusById('edit-add-author');
    setForm((prev) => ({ ...prev, authors: prev.authors.filter((_, i) => i !== index) }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const result = parseBookForm(form);
    if ('error' in result) {
      setError(result.error);
      document.getElementById(`edit-${result.field}`)?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Inchangées, elles ne sont pas envoyées : le serveur n'a peut-être pas encore lu celles du fichier.
      const { tags, ...patch } = result.patch;
      const tagsChanged = JSON.stringify(tags) !== JSON.stringify(book.tags);
      onSaved(await api.updateBook(book.id, tagsChanged ? result.patch : patch));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setSaving(false);
      setError(formatError(err));
      focusById('edit-save');
    }
  }

  return (
    <form className="edit-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
      <fieldset className="edit-fields" disabled={saving}>
        <label className="field">
          <span>{t('field.title')}</span>
          <input type="text" required {...field('title')} />
        </label>

        {form.authors.map((author, index) => {
          const label = form.authors.length > 1 ? t('edit.authorNumber', { number: index + 1 }) : t('edit.author');
          return (
            <div key={index} className="author-row" role="group" aria-label={label}>
              <label className="field">
                <span>{label}</span>
                <input
                  id={`edit-author-${index}`}
                  type="text"
                  placeholder={t('edit.authorPlaceholder')}
                  value={author.name}
                  onChange={(event) => updateAuthor(index, { name: event.target.value })}
                />
              </label>
              <label className="field">
                <span>{t('edit.sortName')}</span>
                <input
                  type="text"
                  placeholder={t('edit.sortNamePlaceholder')}
                  value={author.file_as}
                  onChange={(event) => updateAuthor(index, { file_as: event.target.value })}
                />
              </label>
              <button
                type="button"
                className="btn btn-danger"
                aria-label={t('edit.removeAuthorNamed', { author: author.name || index + 1 })}
                onClick={() => removeAuthor(index)}
              >
                {t('edit.removeAuthor')}
              </button>
            </div>
          );
        })}
        <button type="button" id="edit-add-author" className="btn edit-add-author" onClick={addAuthor}>
          <PlusIcon size={18} />
          {t('edit.addAuthor')}
        </button>

        <div className="edit-series">
          <label className="field">
            <span>{t('field.series')}</span>
            <input type="text" {...field('series')} />
          </label>
          <label className="field">
            <span>{t('field.series_index')}</span>
            <input type="text" inputMode="decimal" {...field('seriesIndex')} />
          </label>
        </div>

        <div className="form-grid">
          <label className="field">
            <span>{t('field.language')}</span>
            <input type="text" placeholder={t('edit.languagePlaceholder')} autoCapitalize="none" {...field('language')} />
          </label>
          <label className="field">
            <span>{t('field.isbn')}</span>
            <input type="text" placeholder={t('edit.isbnPlaceholder')} {...field('isbn')} />
          </label>
          <label className="field">
            <span>{t('field.publisher')}</span>
            <input type="text" {...field('publisher')} />
          </label>
          <label className="field">
            <span>{t('field.published_date')}</span>
            <input type="text" placeholder={t('edit.datePlaceholder')} {...field('publishedDate')} />
          </label>
        </div>

        <TagsInput id="edit-tags" label={t('field.tags')} tags={form.tags} onChange={(tags) => setForm((prev) => ({ ...prev, tags }))} known={known} />

        <label className="field">
          <span>{t('field.description')}</span>
          <textarea rows={6} {...field('description')} />
        </label>
      </fieldset>

      <div className="edit-bar">
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button type="button" className="btn" disabled={saving} onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button type="submit" id="edit-save" className="btn btn-primary" disabled={saving}>
          {t(saving ? 'common.saving' : 'common.save')}
        </button>
      </div>
    </form>
  );
}
