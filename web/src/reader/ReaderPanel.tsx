import { useEffect, useRef, type ReactNode } from 'react';
import { CloseIcon } from '../components/Icons';
import { useTranslate } from '../i18n/useTranslate';

interface ReaderPanelProps {
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}

/** Volet du lecteur, dans la page : le livre reste visible à côté dès que la largeur le permet. */
export function ReaderPanel({ title, className = '', onClose, children }: ReaderPanelProps) {
  const t = useTranslate();
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section className={`reader-panel ${className}`} aria-labelledby="reader-panel-title">
      <header className="reader-panel-head">
        <h2 id="reader-panel-title" ref={headingRef} tabIndex={-1}>
          {title}
        </h2>
        <button type="button" className="btn-plain" aria-label={t('common.close')} onClick={onClose}>
          <CloseIcon size={22} />
        </button>
      </header>
      {children}
    </section>
  );
}
