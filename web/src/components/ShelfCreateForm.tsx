import { useId, useState, type FormEvent } from 'react';
import { useTranslate } from '../i18n/useTranslate';

interface ShelfCreateFormProps {
  submitLabel: string;
  onSubmit: (name: string) => void;
}

/** Création rapide quand il n'existe encore aucune étagère. */
export function ShelfCreateForm({ submitLabel, onSubmit }: ShelfCreateFormProps) {
  const t = useTranslate();
  const inputId = useId();
  const [name, setName] = useState('');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed) onSubmit(trimmed);
  }

  return (
    <form className="shelf-quick-form" onSubmit={handleSubmit}>
      <label className="muted" htmlFor={inputId}>
        {t('shelves.createFirst')}
      </label>
      <input
        id={inputId}
        type="text"
        maxLength={60}
        placeholder={t('shelves.namePlaceholder')}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button type="submit" className="btn btn-primary">
        {submitLabel}
      </button>
    </form>
  );
}
