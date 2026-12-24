import { LANGUAGE_CODES, getLanguageEntry, parseLanguageChoice } from '../i18n/languages';
import { useTranslate } from '../i18n/useTranslate';
import { AccountSelect, type AccountPickerProps } from './AccountSelect';

export function LanguagePicker({ settings, ...handlers }: AccountPickerProps) {
  const t = useTranslate();
  return (
    <AccountSelect
      setting="language"
      value={parseLanguageChoice(settings.language)}
      title={t('settings.language.title')}
      hint={t('settings.language.hint')}
      options={[
        { value: 'auto', label: t('settings.language.auto') },
        ...LANGUAGE_CODES.map((code) => ({ value: code, label: getLanguageEntry(code).name, lang: code })),
      ]}
      {...handlers}
    />
  );
}
