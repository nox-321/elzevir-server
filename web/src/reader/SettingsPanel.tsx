import { useId, useSyncExternalStore } from 'react';
import { formatPercent } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { getThemeChoice, setThemeChoice, subscribeToThemeChoice, THEME_CHOICES } from '../theme';
import { ReaderPanel } from './ReaderPanel';
import { FONT_SIZES, stepFontSize, type ReaderFlow, type ReaderSettings } from './settings';

const FLOWS: readonly ReaderFlow[] = ['paginated', 'scrolled'];

interface SettingsPanelProps {
  settings: ReaderSettings;
  fixedLayout: boolean;
  onChange: (patch: Partial<ReaderSettings>) => void;
  onClose: () => void;
}

export function SettingsPanel({ settings, fixedLayout, onChange, onClose }: SettingsPanelProps) {
  const t = useTranslate();
  const id = useId();
  const theme = useSyncExternalStore(subscribeToThemeChoice, getThemeChoice);
  const { fontSize, flow } = settings;
  const shortcuts: ReadonlyArray<[keys: string, action: string]> = [
    ['← →', t('reader.shortcut.turn')],
    [t('reader.key.space'), t('reader.nextPage')],
    ['T', t('reader.toc')],
    ['R', t('reader.shortcut.settings')],
    ['D', t('reader.shortcut.flow')],
    ['+ −', t('reader.textSize')],
    [t('reader.key.escape'), t('reader.shortcut.escape')],
  ];

  return (
    <ReaderPanel title={t('reader.settings')} onClose={onClose}>
      <div className="reader-panel-body reader-settings">
        {fixedLayout ? (
          <p className="muted">{t('reader.fixedLayout')}</p>
        ) : (
          <>
            <div role="group" aria-labelledby={`${id}-size`}>
              <h3 id={`${id}-size`}>{t('reader.textSize')}</h3>
              <div className="reader-size">
                <button
                  type="button"
                  className="btn"
                  aria-label={t('reader.smaller')}
                  disabled={fontSize === FONT_SIZES[0]}
                  onClick={() => onChange({ fontSize: stepFontSize(fontSize, -1) })}
                >
                  A−
                </button>
                <output>{formatPercent(fontSize)}</output>
                <button
                  type="button"
                  className="btn"
                  aria-label={t('reader.larger')}
                  disabled={fontSize === FONT_SIZES.at(-1)}
                  onClick={() => onChange({ fontSize: stepFontSize(fontSize, 1) })}
                >
                  A+
                </button>
              </div>
            </div>
            <div role="group" aria-labelledby={`${id}-flow`}>
              <h3 id={`${id}-flow`}>{t('reader.flow')}</h3>
              <div className="segmented">
                {FLOWS.map((value) => (
                  <button key={value} type="button" className="segmented-btn" aria-pressed={flow === value} onClick={() => onChange({ flow: value })}>
                    {t(`reader.flow.${value}`)}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        <div role="group" aria-labelledby={`${id}-theme`}>
          <h3 id={`${id}-theme`}>{t('theme.title')}</h3>
          <div className="segmented">
            {THEME_CHOICES.map((value) => (
              <button key={value} type="button" className="segmented-btn" aria-pressed={theme === value} onClick={() => setThemeChoice(value)}>
                {t(`theme.${value}`)}
              </button>
            ))}
          </div>
        </div>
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
      </div>
    </ReaderPanel>
  );
}
