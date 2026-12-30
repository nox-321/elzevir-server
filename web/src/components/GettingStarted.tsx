import { useId, useState } from 'react';
import { RichText } from '../i18n/RichText';
import { useTranslate } from '../i18n/useTranslate';
import { APPLICATION_PATH, PAIRING_PATH } from '../routes';
import { CheckIcon, ChevronIcon } from './Icons';

const FOLDED_KEY = 'elzevir.guide.folded';

const STEPS = ['book', 'device', 'phone'] as const;
export type GuideStep = (typeof STEPS)[number];

function readFolded(): boolean {
  try {
    return window.localStorage.getItem(FOLDED_KEY) !== null;
  } catch {
    return false;
  }
}

function saveFolded(folded: boolean): void {
  try {
    if (folded) window.localStorage.setItem(FOLDED_KEY, '1');
    else window.localStorage.removeItem(FOLDED_KEY);
  } catch {
    // localStorage indisponible : le guide sera déplié à la prochaine visite.
  }
}

interface GettingStartedProps {
  done: Record<GuideStep, boolean>;
  onAddBook: () => void;
  onNavigate: (path: string) => void;
  onHide: () => Promise<void>;
}

/** Guide « Pour commencer » d'une bibliothèque neuve. Les étapes se cochent d'après ce que sait le serveur. */
export function GettingStarted({ done, onAddBook, onNavigate, onHide }: GettingStartedProps) {
  const t = useTranslate();
  const listId = useId();
  const [folded, setFolded] = useState(readFolded);
  const [hiding, setHiding] = useState(false);
  const count = STEPS.filter((step) => done[step]).length;

  function toggle() {
    setFolded(!folded);
    saveFolded(!folded);
  }

  async function hide() {
    setHiding(true);
    await onHide();
    setHiding(false);
  }

  const actions: Record<GuideStep, () => void> = {
    book: onAddBook,
    device: () => onNavigate(PAIRING_PATH),
    phone: () => onNavigate(APPLICATION_PATH),
  };

  return (
    <section className="start-guide" aria-labelledby={`${listId}-title`}>
      <div className="start-head">
        <h2 id={`${listId}-title`}>
          <button type="button" aria-expanded={!folded} aria-controls={listId} onClick={toggle}>
            <ChevronIcon className="settings-chevron" />
            <span>{t('start.title')}</span>
            <span className="start-progress">
              {count === STEPS.length ? t('start.ready') : t('start.progress', { done: count, total: STEPS.length })}
            </span>
          </button>
        </h2>
        <button type="button" className="btn-text" disabled={hiding} onClick={() => void hide()}>
          {t('start.hide')}
        </button>
      </div>
      <ol id={listId} className="start-steps" hidden={folded}>
        {STEPS.map((step, index) => (
          <li key={step} className={done[step] ? 'start-step start-step--done' : 'start-step'}>
            <span className="start-mark" aria-hidden="true">
              {done[step] ? <CheckIcon size={16} /> : index + 1}
            </span>
            <div className="start-text">
              <h3>
                {t(`start.${step}`)}
                {done[step] && <span className="sr-only"> ({t('start.done')})</span>}
              </h3>
              {!done[step] && (
                <>
                  <p>
                    <RichText text={t(`start.${step}.text`)} />
                  </p>
                  <div className="start-actions">
                    {step === 'device' && (
                      <a className="btn" href={t('start.device.moduleUrl')} target="_blank" rel="noreferrer">
                        {t('start.device.module')}
                      </a>
                    )}
                    <button type="button" className="btn" onClick={actions[step]}>
                      {t(step === 'book' ? 'library.add' : `start.${step}.action`)}
                    </button>
                  </div>
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
