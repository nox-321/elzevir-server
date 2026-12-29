import { useEffect, useId, useMemo, useRef, useState, type ComponentType, type MouseEvent } from 'react';
import type { ServerModule } from '../api';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { menuEntries, type MenuEntry } from '../modulePanel';
import { modulePath, type Route } from '../routes';
import { LibraryIcon, ModuleIcon, MoreIcon, QuoteIcon, SettingsIcon, ShelfIcon, StatisticsIcon, TrashIcon, type IconProps } from './Icons';

interface MainNavProps {
  route: Route;
  /** Modules du serveur ; `null` : inconnus, ou compte sans droit sur eux. */
  modules: ServerModule[] | null;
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

type LinkClick = (event: MouseEvent<HTMLAnchorElement>, path: string) => void;

/**
 * Barre en bas sous 900 px, colonne à gauche au-delà (la bascule est purement CSS). La colonne montre chaque module ; la
 * barre n'a de place que pour un seul, et les range dans « Plus » à partir de deux.
 */
export function MainNav({ route, modules, onNavigate }: MainNavProps) {
  const t = useTranslate();
  const language = useLanguage();
  const entries = useMemo(() => menuEntries(modules ?? [], language), [modules, language]);
  // La fiche d'un livre et sa modification dépendent de la bibliothèque.
  const inBook = route.kind === 'book' || route.kind === 'edit' || route.kind === 'enrich';
  const activeKind = inBook ? 'library' : route.kind === 'application' ? 'settings' : route.kind;
  const activeModule = route.kind === 'module' ? route.moduleId : null;

  const handleClick: LinkClick = (event, path) => {
    // Laisse au navigateur l'ouverture dans un nouvel onglet ou une nouvelle fenêtre.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  };

  const grouped = entries.length > 1;
  const variant = `${entries.length > 0 ? ' main-nav--modules' : ''}${grouped ? ' main-nav--more' : ''}`;
  return (
    <nav className={`main-nav${variant}`} aria-label={t('nav.label')}>
      <span className="main-nav-brand" aria-hidden="true">
        <img src="/icon.svg" alt="" width={32} height={32} />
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
      {entries.map(({ id, label }) => (
        <a
          key={`module ${id}`}
          href={modulePath(id)}
          className="main-nav-link main-nav-link--module"
          title={label}
          aria-current={id === activeModule ? 'page' : undefined}
          onClick={(event) => handleClick(event, modulePath(id))}
        >
          <span className="main-nav-icon">
            <ModuleIcon size={22} />
          </span>
          <bdi className="main-nav-label">{label}</bdi>
        </a>
      ))}
      {grouped && <MoreEntries entries={entries} activeModule={activeModule} onLinkClick={handleClick} />}
    </nav>
  );
}

interface MoreEntriesProps {
  entries: readonly MenuEntry[];
  activeModule: string | null;
  onLinkClick: LinkClick;
}

/** « Plus » : liste des modules dépliée au-dessus de la barre. */
function MoreEntries({ entries, activeModule, onLinkClick }: MoreEntriesProps) {
  const t = useTranslate();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: Event) {
      if (!(event.target instanceof Node && rootRef.current?.contains(event.target))) setOpen(false);
    }
    // Un appui dans le panneau d'un module n'arrive pas ici, mais il y emmène le focus.
    function closeOnBlur() {
      setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', closeOnBlur);
    window.addEventListener('popstate', closeOnBlur);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', closeOnBlur);
      window.removeEventListener('popstate', closeOnBlur);
    };
  }, [open]);

  const active = entries.some(({ id }) => id === activeModule);
  return (
    <div className="main-nav-more" ref={rootRef}>
      <button
        type="button"
        ref={buttonRef}
        className="main-nav-link"
        aria-expanded={open}
        aria-controls={listId}
        aria-current={active ? 'true' : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="main-nav-icon">
          <MoreIcon size={22} />
        </span>
        {t('nav.more')}
      </button>
      <ul id={listId} className="main-nav-more-list" hidden={!open}>
        {entries.map(({ id, label }) => (
          <li key={id}>
            <a
              href={modulePath(id)}
              aria-current={id === activeModule ? 'page' : undefined}
              onClick={(event) => {
                onLinkClick(event, modulePath(id));
                if (!event.defaultPrevented) return;
                // Le lien disparaît avec la liste : le clavier reste sur « Plus ».
                buttonRef.current?.focus();
                setOpen(false);
              }}
            >
              <ModuleIcon size={20} />
              <bdi className="main-nav-label">{label}</bdi>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
