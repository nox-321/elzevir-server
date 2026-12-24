import type { BookFormat } from '../api';

interface BookCoverProps {
  /** Adresse de l'image ; `null` sans couverture. */
  src: string | null;
  title: string;
  authors: string;
  /** Écrit à la place d'une couverture absente, dans une vignette. */
  format: BookFormat;
  /** Vignette trop petite pour porter le titre. */
  compact?: boolean;
  lazy?: boolean;
}

/** Couverture décorative : le titre est toujours écrit à côté. */
export function BookCover({ src, title, authors, format, compact = false, lazy = false }: BookCoverProps) {
  if (src !== null) {
    return <img src={src} alt="" className="book-cover" loading={lazy ? 'lazy' : 'eager'} draggable={false} />;
  }
  if (compact) {
    return (
      <span className="book-cover book-cover--empty" aria-hidden="true">
        {format.toUpperCase()}
      </span>
    );
  }
  return (
    <span className="book-cover book-cover--empty book-cover--titled" aria-hidden="true">
      <span className="book-cover-title">{title}</span>
      <span className="book-cover-author">{authors}</span>
    </span>
  );
}
