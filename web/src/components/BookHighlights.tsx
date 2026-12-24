import { useEffect, useState, type MouseEvent } from 'react';
import { api, type HighlightList } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { highlightsPath } from '../routes';
import { HighlightItem } from './HighlightItem';

const SHOWN = 3;

/** Premières citations d'un livre, sur sa fiche ; rien s'il n'en a pas, ou si elles n'ont pas pu être lues. */
export function BookHighlights({ bookId, onNavigate }: { bookId: number; onNavigate: (path: string) => void }) {
  const t = useTranslate();
  const [list, setList] = useState<HighlightList | null>(null);

  useEffect(() => {
    let current = true;
    api.listHighlights({ book: bookId, limit: SHOWN }).then(
      (next) => current && setList(next),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [bookId]);

  if (!list || list.total === 0) return null;
  const path = highlightsPath(bookId);

  function follow(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <section className="detail-highlights">
      <h2>{t('highlights.title')}</h2>
      <ul className="highlight-list">
        {list.items.map((item) => (
          <HighlightItem key={item.id} item={item} />
        ))}
      </ul>
      <a className="btn" href={path} onClick={follow}>
        {t('highlights.seeAll', { count: list.total })}
      </a>
    </section>
  );
}
