interface BookCoverProps {
  /** Adresse de l'image ; `null` sans couverture. */
  src: string | null;
  title: string;
  authors: string;
  /** Vignette trop petite pour porter le titre. */
  compact?: boolean;
  lazy?: boolean;
}

/** Couverture décorative : le titre est toujours écrit à côté. */
export function BookCover({ src, title, authors, compact = false, lazy = false }: BookCoverProps) {
  if (src !== null) {
    return <img src={src} alt="" className="book-cover" loading={lazy ? 'lazy' : 'eager'} draggable={false} />;
  }
  if (compact) {
    return (
      <span className="book-cover book-cover--empty" aria-hidden="true">
        EPUB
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
