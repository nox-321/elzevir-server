import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, api, formatError, type BookDetail } from '../api';
import { focusById } from '../focus';
import { useTranslate } from '../i18n/useTranslate';
import { StarIcon } from './Icons';
import type { Notify } from './Notice';

const MAX_REVIEW = 20_000;

type Review = Pick<BookDetail, 'rating' | 'review'>;

interface BookReviewProps {
  book: BookDetail;
  onChange: (review: Review) => void;
  notify: Notify;
  onUnauthorized: () => void;
}

/** Note et avis personnels. La note s'enregistre aussitôt, l'avis avec son bouton. */
export function BookReview({ book, onChange, notify, onUnauthorized }: BookReviewProps) {
  const t = useTranslate();
  const id = useId();
  const saved = book.review ?? '';
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(saved), [saved]);

  async function save(change: Partial<Review>) {
    const previous: Review = { rating: book.rating, review: book.review };
    setBusy(true);
    setError(null);
    // La note choisie se voit tout de suite.
    if (change.rating !== undefined) onChange({ ...previous, rating: change.rating });
    try {
      onChange(await api.updateReview(book.id, change));
      if (change.review !== undefined) notify('info', t('review.saved'));
    } catch (err) {
      onChange(previous);
      if (err instanceof ApiError && err.status === 401) onUnauthorized();
      else setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save({ review: draft.trim() === '' ? null : draft });
  }

  return (
    <section className="detail-review" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('review.title')}</h2>
      <p className="muted">{t('review.private')}</p>
      <div className="review-rating">
        <fieldset className="stars" disabled={busy}>
          <legend className="sr-only">{t('review.rating')}</legend>
          {[1, 2, 3, 4, 5].map((value) => (
            <label key={value} className={value <= (book.rating ?? 0) ? 'star star--on' : 'star'}>
              <input
                type="radio"
                className="sr-only"
                id={`${id}-${value}`}
                name={`${id}-rating`}
                checked={book.rating === value}
                aria-label={t('review.stars', { count: value })}
                onChange={() => void save({ rating: value })}
              />
              <StarIcon size={26} />
            </label>
          ))}
        </fieldset>
        {book.rating !== null && (
          <button
            type="button"
            className="btn-link"
            disabled={busy}
            onClick={() => {
              void save({ rating: null });
              focusById(`${id}-1`);
            }}
          >
            {t('review.clearRating')}
          </button>
        )}
      </div>
      <form className="field" onSubmit={handleSubmit}>
        <label htmlFor={`${id}-review`}>{t('review.text')}</label>
        <textarea id={`${id}-review`} rows={4} maxLength={MAX_REVIEW} value={draft} onChange={(event) => setDraft(event.target.value)} />
        {draft.trim() !== saved.trim() && (
          <div className="corrections-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {t('common.save')}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setDraft(saved)}>
              {t('common.cancel')}
            </button>
          </div>
        )}
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
