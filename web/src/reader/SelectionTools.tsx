import type { CSSProperties } from 'react';
import { PencilIcon } from '../components/Icons';
import { useTranslate } from '../i18n/useTranslate';
import { HIGHLIGHT_COLORS, highlightHex } from './highlightColors';

interface SelectionToolsProps {
  busy: boolean;
  onHighlight: (color: string, withNote: boolean) => void;
}

/** Ce que l'on peut faire du passage choisi. En bas : le menu du navigateur, sur téléphone, s'ouvre au-dessus de la sélection. */
export function SelectionTools({ busy, onHighlight }: SelectionToolsProps) {
  const t = useTranslate();
  return (
    <div className="reader-message selection-tools" role="toolbar" aria-label={t('reader.selection')}>
      {HIGHLIGHT_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          className="color-dot"
          style={{ '--dot': highlightHex(color) } as CSSProperties}
          aria-label={t('reader.highlightIn', { color: t(`reader.color.${color}`) })}
          disabled={busy}
          onClick={() => onHighlight(color, false)}
        />
      ))}
      <button type="button" className="btn-plain" aria-label={t('reader.highlightWithNote')} disabled={busy} onClick={() => onHighlight(HIGHLIGHT_COLORS[0], true)}>
        <PencilIcon size={22} />
      </button>
    </div>
  );
}
