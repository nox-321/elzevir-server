import { useTranslate } from '../i18n/useTranslate';
import type { ComicFit, ReadingDirection } from './comicSettings';
import { ReaderPanel } from './ReaderPanel';
import { ChoiceSetting, Shortcuts, ThemeSetting } from './SettingsParts';

const FITS: readonly ComicFit[] = ['width', 'height'];
const DIRECTIONS: readonly ReadingDirection[] = ['ltr', 'rtl'];

interface ComicSettingsPanelProps {
  fit: ComicFit;
  direction: ReadingDirection;
  onFit: (fit: ComicFit) => void;
  onDirection: (direction: ReadingDirection) => void;
  onClose: () => void;
}

export function ComicSettingsPanel({ fit, direction, onFit, onDirection, onClose }: ComicSettingsPanelProps) {
  const t = useTranslate();
  return (
    <ReaderPanel title={t('reader.settings')} onClose={onClose}>
      <div className="reader-panel-body reader-settings">
        <ChoiceSetting title={t('comic.fit')} choices={FITS.map((value) => ({ value, label: t(`comic.fit.${value}`) }))} value={fit} onChange={onFit} />
        <ChoiceSetting
          title={t('detail.direction')}
          choices={DIRECTIONS.map((value) => ({ value, label: t(`detail.direction.${value}`) }))}
          value={direction}
          onChange={onDirection}
        />
        <ThemeSetting />
        <Shortcuts
          shortcuts={[
            ['← →', t('reader.shortcut.turn')],
            [t('reader.key.space'), t('comic.shortcut.scroll')],
            [t('comic.key.ends'), t('comic.shortcut.ends')],
            ['R', t('reader.shortcut.settings')],
            ['D', t('comic.shortcut.fit')],
            [t('reader.key.escape'), t('reader.shortcut.escape')],
          ]}
        />
      </div>
    </ReaderPanel>
  );
}
