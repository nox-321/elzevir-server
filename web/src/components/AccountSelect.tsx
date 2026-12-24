import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, api, formatError, type AccountSettings } from '../api';
import { useTranslate } from '../i18n/useTranslate';
import { ChevronIcon } from './Icons';

export interface AccountPickerProps {
  settings: AccountSettings;
  /** Appelé une fois le réglage enregistré. */
  onChange: (change: Partial<AccountSettings>) => void;
  onUnauthorized: () => void;
}

interface AccountSelectProps<Key extends keyof AccountSettings> extends Omit<AccountPickerProps, 'settings'> {
  setting: Key;
  value: AccountSettings[Key];
  title: string;
  hint: string;
  options: ReadonlyArray<{ value: AccountSettings[Key]; label: string; lang?: string }>;
}

/** Réglage du compte, enregistré sur le serveur dès qu'il est choisi. */
export function AccountSelect<Key extends keyof AccountSettings>({
  setting,
  value,
  title,
  hint,
  options,
  onChange,
  onUnauthorized,
}: AccountSelectProps<Key>) {
  const t = useTranslate();
  const selectId = useId();
  const hintId = useId();
  const selectRef = useRef<HTMLSelectElement | null>(null);
  const [pending, setPending] = useState<AccountSettings[Key] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saving = pending !== null;
  const wasSaving = useRef(false);
  // Une erreur est écrite dans la langue du moment : elle ne survit pas à un changement de langue.
  useEffect(() => setError(null), [t]);

  // Une liste désactivée pendant l'enregistrement perd le clavier : on le lui rend.
  useEffect(() => {
    if (wasSaving.current && !saving && document.activeElement === document.body) selectRef.current?.focus({ preventScroll: true });
    wasSaving.current = saving;
  }, [saving]);

  async function handleChange(raw: string) {
    const next = options.find((option) => String(option.value) === raw)?.value;
    if (next === undefined) return;
    const change = { [setting]: next } as Partial<AccountSettings>;
    setPending(next);
    setError(null);
    try {
      await api.updateAccount(change);
      onChange(change);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(formatError(err));
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="theme-picker">
      <h3>
        <label htmlFor={selectId} className="settings-row-title">
          {title}
        </label>
      </h3>
      <div className="select-btn">
        <select
          ref={selectRef}
          id={selectId}
          aria-describedby={hintId}
          value={String(pending ?? value)}
          disabled={saving}
          onChange={(event) => void handleChange(event.target.value)}
        >
          {options.map((option) => (
            <option key={String(option.value)} value={String(option.value)} lang={option.lang}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronIcon />
      </div>
      <p id={hintId} className="settings-row-hint">
        {hint}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
