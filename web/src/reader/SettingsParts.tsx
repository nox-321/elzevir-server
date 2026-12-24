import { useId, useSyncExternalStore } from 'react';
import { useTranslate } from '../i18n/useTranslate';
import { getThemeChoice, setThemeChoice, subscribeToThemeChoice, THEME_CHOICES } from '../theme';

interface ChoiceSettingProps<Value extends string> {
  title: string;
  choices: ReadonlyArray<{ value: Value; label: string }>;
  value: Value;
  onChange: (value: Value) => void;
}

/** Réglage à quelques valeurs, toutes visibles. */
export function ChoiceSetting<Value extends string>({ title, choices, value, onChange }: ChoiceSettingProps<Value>) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      <div className="segmented">
        {choices.map((choice) => (
          <button key={choice.value} type="button" className="segmented-btn" aria-pressed={choice.value === value} onClick={() => onChange(choice.value)}>
            {choice.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ThemeSetting() {
  const t = useTranslate();
  const theme = useSyncExternalStore(subscribeToThemeChoice, getThemeChoice);
  return (
    <ChoiceSetting
      title={t('theme.title')}
      choices={THEME_CHOICES.map((value) => ({ value, label: t(`theme.${value}`) }))}
      value={theme}
      onChange={setThemeChoice}
    />
  );
}

/** Affichés seulement avec une souris, donc sans doute un clavier. */
export function Shortcuts({ shortcuts }: { shortcuts: ReadonlyArray<readonly [keys: string, action: string]> }) {
  const t = useTranslate();
  return (
    <div className="reader-shortcuts">
      <h3>{t('reader.shortcuts')}</h3>
      <dl>
        {shortcuts.map(([keys, action]) => (
          <div key={keys}>
            <dt>{keys}</dt>
            <dd>{action}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
