import { DATE_FORMATS, TIME_FORMATS, parseDateFormat, parseTimeFormat } from '../dateFormats';
import { formatNumericDate, formatTime } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { AccountSelect, type AccountPickerProps } from './AccountSelect';

/** Formats de date et d'heure ; chaque choix montre la date ou l'heure actuelle. */
export function DateTimePickers({ settings, ...handlers }: AccountPickerProps) {
  const t = useTranslate();
  const now = new Date();
  return (
    <>
      <AccountSelect
        setting="date_format"
        value={parseDateFormat(settings.date_format)}
        title={t('settings.dateFormat.title')}
        hint={t('settings.dateFormat.hint', { example: formatNumericDate(now, 'auto') })}
        options={DATE_FORMATS.map((format) => ({
          value: format,
          label: t(`settings.dateFormat.${format}`, { example: formatNumericDate(now, format) }),
        }))}
        {...handlers}
      />
      <AccountSelect
        setting="time_format"
        value={parseTimeFormat(settings.time_format)}
        title={t('settings.timeFormat.title')}
        hint={t('settings.timeFormat.hint', { example: formatTime(now, 'auto') })}
        options={TIME_FORMATS.map((format) => ({
          value: format,
          label: t(`settings.timeFormat.${format}`, { example: formatTime(now, format) }),
        }))}
        {...handlers}
      />
    </>
  );
}
