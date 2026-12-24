import { useRef, useState, type KeyboardEvent } from 'react';
import type { ReadingDay } from '../api';
import { capitalize, formatDuration, formatLongDate } from '../format';
import { getLanguage } from '../i18n/language';
import { useTranslate } from '../i18n/useTranslate';
import { LEVEL_MINUTES, monthsOf, parseDay, readingLevel, shiftDay, toDay, type Day } from '../readingCalendar';

const STEPS: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
/** Demi-largeur gardée à l'infobulle près des bords. */
const TIP_HALF_WIDTH = 84;

interface Tip {
  day: Day;
  left: number;
  top: number;
}

/** Une case par jour, d'autant plus soutenue que l'on a lu longtemps ce jour-là. Les flèches passent d'un jour à l'autre. */
export function ReadingCalendar({ year, days }: { year: number; days: ReadingDay[] }) {
  const t = useTranslate();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const today = toDay(new Date());
  const byDay = new Map(days.map((day) => [day.day, day]));
  /** Seule case atteinte par la touche Tab. */
  const [reached, setReached] = useState<Day | null>(null);
  const entry = reached?.startsWith(`${year}-`) ? reached : (days.at(-1)?.day ?? `${year}-01-01`);

  function show(day: Day, cell: HTMLElement) {
    const root = rootRef.current;
    if (!root) return;
    const box = root.getBoundingClientRect();
    const rect = cell.getBoundingClientRect();
    const center = rect.left + rect.width / 2 - box.left;
    setTip({ day, left: Math.max(TIP_HALF_WIDTH, Math.min(box.width - TIP_HALF_WIDTH, center)), top: rect.top - box.top });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') setTip(null);
    const step = STEPS[event.key];
    const from = (event.target as HTMLElement).dataset['day'];
    if (step === undefined || !from) return;
    event.preventDefault();
    rootRef.current?.querySelector<HTMLElement>(`[data-day="${shiftDay(from, step)}"]`)?.focus();
  }

  function describe(day: Day): string {
    const read = byDay.get(day);
    return read ? `${formatDuration(read.seconds)} · ${t('stats.pages', { count: read.pages })}` : t('stats.noReading');
  }

  const [first, second, third] = LEVEL_MINUTES;
  const legend = [
    t('stats.level.none'),
    t('stats.level.under', { minutes: first }),
    t('stats.level.between', { from: first, to: second }),
    t('stats.level.between', { from: second, to: third }),
    t('stats.level.over', { minutes: third }),
  ];

  return (
    <div className="reading-calendar" ref={rootRef} onKeyDown={handleKeyDown} onPointerLeave={() => setTip(null)}>
      <div className="reading-months">
        {monthsOf(year).map(({ offset, days: month }, index) => {
          const name = capitalize(new Date(year, index, 1).toLocaleDateString(getLanguage(), { month: 'long' }));
          return (
            <div key={name} role="group" aria-label={`${name} ${year}`}>
              <h3>{name}</h3>
              <div className="reading-month">
                {month.map((day, position) => (
                  <button
                    key={day}
                    type="button"
                    data-day={day}
                    data-level={readingLevel(byDay.get(day)?.seconds ?? 0)}
                    className={`reading-day${day > today ? ' reading-day--future' : ''}`}
                    style={position === 0 ? { gridColumnStart: offset + 1 } : undefined}
                    tabIndex={day === entry ? 0 : -1}
                    aria-label={t('stats.day', { day: formatLongDate(parseDay(day)), reading: describe(day) })}
                    onPointerEnter={(event) => show(day, event.currentTarget)}
                    onClick={(event) => show(day, event.currentTarget)}
                    onFocus={(event) => {
                      setReached(day);
                      show(day, event.currentTarget);
                    }}
                    onBlur={() => setTip(null)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <ul className="reading-legend">
        {legend.map((label, level) => (
          <li key={label}>
            <span className="reading-swatch" data-level={level} aria-hidden="true" />
            {label}
          </li>
        ))}
      </ul>
      {tip && (
        <div className="reading-tip" style={{ left: tip.left, top: tip.top }} aria-hidden="true">
          <strong>{describe(tip.day)}</strong>
          <span>{formatLongDate(parseDay(tip.day))}</span>
        </div>
      )}
    </div>
  );
}
