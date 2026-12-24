import { useEffect, useId, useRef, useState } from 'react';
import { useTranslate } from '../i18n/useTranslate';

interface CopyFieldProps {
  label: string;
  value: string;
}

/** Valeur en lecture seule avec bouton « Copier ». */
export function CopyField({ label, value }: CopyFieldProps) {
  const t = useTranslate();
  const id = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const [feedback, setFeedback] = useState<'copied' | 'selected' | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    const input = inputRef.current;
    if (!input) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(value);
      copied = true;
    } catch {
      // API indisponible en HTTP (hors localhost) : repli sur la sélection du champ.
      input.focus();
      input.select();
      copied = document.execCommand('copy');
    }
    setFeedback(copied ? 'copied' : 'selected');
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setFeedback(null);
    }, 2000);
  }

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="copy-row">
        <input ref={inputRef} id={id} type="text" readOnly value={value} onFocus={(event) => event.target.select()} />
        <button type="button" className="btn" aria-label={t('copy.copyNamed', { label })} onClick={() => void handleCopy()}>
          <span aria-live="polite">{t(`copy.${feedback ?? 'copy'}`)}</span>
        </button>
      </div>
    </div>
  );
}
