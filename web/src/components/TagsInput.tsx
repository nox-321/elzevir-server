import { useId, useState, type KeyboardEvent } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { MAX_TAG_LENGTH, addTags, tagKey } from '../tags';
import { CloseIcon } from './Icons';

interface TagsInputProps {
  id: string;
  label: string;
  tags: readonly string[];
  onChange: (tags: string[]) => void;
  /** Étiquettes déjà portées par des livres, proposées pendant la saisie. */
  known: readonly string[];
}

/** Étiquettes retirables une à une, et champ pour en ajouter : Entrée, virgule ou sortie du champ. */
export function TagsInput({ id, label, tags, onChange, known }: TagsInputProps) {
  const t = useTranslate();
  const listId = useId();
  const [typed, setTyped] = useState('');
  const present = new Set(tags.map(tagKey));

  function add(value: string) {
    const next = addTags(tags, value);
    if (next.length !== tags.length) onChange(next);
    setTyped('');
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' && typed.trim() !== '') {
      event.preventDefault();
      add(typed);
    } else if (event.key === 'Backspace' && typed === '' && tags.length > 0) onChange(tags.slice(0, -1));
  }

  function handleType(value: string, inputType: string | undefined) {
    // Une proposition choisie remplace le texte d'un coup : elle s'ajoute aussitôt.
    const picked = (inputType === undefined || inputType === 'insertReplacementText') && known.includes(value);
    if (picked || /[,;\n]/.test(value)) add(value);
    else setTyped(value);
  }

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="tags-input">
        {tags.map((tag) => (
          <span key={tag} className="tag">
            {tag}
            <button type="button" aria-label={t('tags.remove', { tag })} onClick={() => onChange(tags.filter((other) => other !== tag))}>
              <CloseIcon size={14} />
            </button>
          </span>
        ))}
        <input
          id={id}
          type="text"
          list={listId}
          maxLength={MAX_TAG_LENGTH * 10}
          placeholder={tags.length === 0 ? t('tags.placeholder') : undefined}
          value={typed}
          onChange={(event) => handleType(event.target.value, (event.nativeEvent as InputEvent).inputType)}
          onKeyDown={handleKeyDown}
          onBlur={() => add(typed)}
        />
      </div>
      <datalist id={listId}>
        {known
          .filter((tag) => !present.has(tagKey(tag)))
          .map((tag) => (
            <option key={tag} value={tag} />
          ))}
      </datalist>
    </div>
  );
}
