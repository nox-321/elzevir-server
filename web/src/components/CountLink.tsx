import { useEffect, useState, type MouseEvent } from 'react';
import { api } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { CORRECTIONS_PATH, DUPLICATES_PATH } from '../routes';
import { ChevronIcon } from './Icons';

const TARGETS = {
  corrections: { path: CORRECTIONS_PATH, count: api.countMetadataProposals },
  duplicates: { path: DUPLICATES_PATH, count: api.countDuplicates },
} as const;

interface CountLinkProps {
  to: keyof typeof TARGETS;
  /** Dans la bibliothèque, il n'apparaît que s'il y a quelque chose à voir. */
  place: 'library' | 'settings';
  onNavigate: (path: string) => void;
}

/** Accès à une page de choses à relire, avec leur nombre. Un échec de lecture est sans conséquence : la page le dira. */
export function CountLink({ to, place, onNavigate }: CountLinkProps) {
  const t = useTranslate();
  const [count, setCount] = useState<number | null>(null);
  const { path } = TARGETS[to];

  useEffect(() => {
    let active = true;
    TARGETS[to].count().then(
      (result) => active && setCount(result.count),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [to]);

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  const label = count === null ? null : count === 0 ? t(`${to}.none`) : t(`${to}.count`, { count });
  if (place === 'library') {
    return count ? (
      <a className="corrections-banner" href={path} onClick={handleClick}>
        <span>{label}</span>
        <ChevronIcon />
      </a>
    ) : null;
  }
  return (
    <div className="settings-row">
      <a className="settings-row-btn" href={path} onClick={handleClick}>
        <span className="settings-row-text">
          <span className="settings-row-title">{t(`${to}.title`)}</span>
          <span className="settings-row-hint">{label ?? t(`${to}.hint`)}</span>
        </span>
        <ChevronIcon className="corrections-chevron" />
      </a>
    </div>
  );
}
