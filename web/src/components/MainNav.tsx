import type { ComponentType, MouseEvent } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import type { Route } from '../routes';
import { LibraryIcon, QuoteIcon, SettingsIcon, ShelfIcon, StatisticsIcon, TrashIcon, type IconProps } from './Icons';

interface MainNavProps {
  route: Route;
  onNavigate: (path: string) => void;
}

interface NavItem {
  kind: 'library' | 'shelves' | 'highlights' | 'statistics' | 'trash' | 'settings';
  path: string;
  Icon: ComponentType<IconProps>;
}

const NAV_ITEMS: readonly NavItem[] = [
  { kind: 'library', path: '/', Icon: LibraryIcon },
  { kind: 'shelves', path: '/shelves', Icon: ShelfIcon },
  { kind: 'highlights', path: '/highlights', Icon: QuoteIcon },
  { kind: 'statistics', path: '/statistics', Icon: StatisticsIcon },
  // Masquée sous 900 px, faute de place : les réglages y mènent.
  { kind: 'trash', path: '/trash', Icon: TrashIcon },
  { kind: 'settings', path: '/settings', Icon: SettingsIcon },
];

/** Barre en bas sous 900 px, colonne à gauche au-delà (la bascule est purement CSS). */
export function MainNav({ route, onNavigate }: MainNavProps) {
  const t = useTranslate();
  // La fiche d'un livre et sa modification dépendent de la bibliothèque.
  const inBook = route.kind === 'book' || route.kind === 'edit' || route.kind === 'enrich';
  const activeKind = inBook ? 'library' : route.kind;

  function handleClick(event: MouseEvent<HTMLAnchorElement>, path: string) {
    // Laisse au navigateur l'ouverture dans un nouvel onglet ou une nouvelle fenêtre.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <nav className="main-nav" aria-label={t('nav.label')}>
      <span className="main-nav-brand" aria-hidden="true">
        Elzevir
      </span>
      {NAV_ITEMS.map(({ kind, path, Icon }) => (
        <a
          key={kind}
          href={path}
          className={`main-nav-link main-nav-link--${kind}`}
          aria-current={kind !== activeKind ? undefined : inBook ? 'true' : 'page'}
          onClick={(event) => handleClick(event, path)}
        >
          <span className="main-nav-icon">
            <Icon size={22} />
          </span>
          {t(`nav.${kind}`)}
        </a>
      ))}
    </nav>
  );
}
