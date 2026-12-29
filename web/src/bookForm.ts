import type { Book, BookPatch } from './api';
import { t } from './i18n/language';

export interface AuthorDraft {
  name: string;
  file_as: string;
}

export interface BookForm {
  title: string;
  authors: AuthorDraft[];
  series: string;
  seriesIndex: string;
  language: string;
  isbn: string;
  publisher: string;
  publishedDate: string;
  description: string;
  tags: string[];
}

export function toBookForm(book: Book): BookForm {
  return {
    title: book.title,
    authors: book.authors.map(({ name, file_as }) => ({ name, file_as })),
    series: book.series ?? '',
    seriesIndex: book.series_index !== null ? String(book.series_index) : '',
    language: book.language ?? '',
    isbn: book.isbn ?? '',
    publisher: book.publisher ?? '',
    publishedDate: book.published_date ?? '',
    description: book.description ?? '',
    tags: book.tags,
  };
}

export type BookFormResult = { patch: BookPatch } | { error: string; field: 'title' | 'seriesIndex' };

/** Modification à envoyer, ou le premier champ à corriger. Un auteur sans nom est ignoré, un champ vide est effacé. */
export function parseBookForm(form: BookForm): BookFormResult {
  const title = form.title.trim();
  if (!title) return { error: t('edit.titleRequired'), field: 'title' };

  const rawIndex = form.seriesIndex.trim();
  const index = rawIndex === '' ? null : Number(rawIndex.replace(',', '.'));
  if (index !== null && (!Number.isFinite(index) || index < 0)) {
    return { error: t('edit.invalidVolume'), field: 'seriesIndex' };
  }

  const series = form.series.trim() || null;
  return {
    patch: {
      title,
      authors: form.authors
        .map((author) => ({ name: author.name.trim(), file_as: author.file_as.trim() }))
        .filter((author) => author.name !== '')
        .map(({ name, file_as }) => (file_as === '' ? { name } : { name, file_as })),
      series,
      series_index: series === null ? null : index,
      language: form.language.trim() || null,
      isbn: form.isbn.trim() || null,
      publisher: form.publisher.trim() || null,
      published_date: form.publishedDate.trim() || null,
      description: form.description.trim() || null,
      tags: form.tags,
    },
  };
}
