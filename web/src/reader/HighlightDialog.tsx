import { useState, type CSSProperties, type FormEvent } from 'react';
import type { PlacedHighlight } from '../api';
import { TrashIcon } from '../components/Icons';
import { Modal } from '../components/Modal';
import { useTranslate } from '../i18n/useTranslate';
import { HIGHLIGHT_COLORS, highlightHex } from './highlightColors';

interface HighlightDialogProps {
  item: PlacedHighlight;
  busy: boolean;
  error: string | null;
  onSave: (values: { note: string | null; color?: string }) => void;
  onDelete: () => void;
  onClose: () => void;
}

/** Note et couleur d'un surlignage, ou sa suppression. */
export function HighlightDialog({ item, busy, error, onSave, onDelete, onClose }: HighlightDialogProps) {
  const t = useTranslate();
  const [note, setNote] = useState(item.note ?? '');
  const [color, setColor] = useState(item.color);
  const dot = (value: string | null) => ({ '--dot': highlightHex(value) }) as CSSProperties;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSave({ note: note.trim() || null, ...(color !== null && color !== item.color && { color }) });
  }

  return (
    <Modal title={t('reader.highlight')} onClose={onClose}>
      <form className="highlight-form" onSubmit={handleSubmit}>
        {item.text && (
          <blockquote className="highlight-quote" style={dot(color)}>
            {item.text}
          </blockquote>
        )}
        {item.can_edit ? (
          <>
            {item.text !== null && (
              <fieldset className="color-choice">
                <legend className="sr-only">{t('reader.highlightColor')}</legend>
                {HIGHLIGHT_COLORS.map((value) => (
                  <label key={value} className="color-dot" style={dot(value)}>
                    <input type="radio" name="highlight-color" className="sr-only" checked={color === value} onChange={() => setColor(value)} />
                    <span className="sr-only">{t(`reader.color.${value}`)}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <div className="field">
              <label htmlFor="highlight-note">{t('reader.highlightNote')}</label>
              <textarea id="highlight-note" rows={4} maxLength={20_000} value={note} onChange={(event) => setNote(event.target.value)} />
            </div>
          </>
        ) : (
          <>
            {item.note && <p>{item.note}</p>}
            <p className="muted">{t('reader.highlightOldModule')}</p>
          </>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {item.can_edit && (
          <div className="modal-actions">
            <button type="button" className="btn btn-danger" disabled={busy} onClick={onDelete}>
              <TrashIcon />
              {t('reader.highlightDelete')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {t('common.save')}
            </button>
          </div>
        )}
      </form>
    </Modal>
  );
}
