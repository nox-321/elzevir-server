/** Jour du calendrier, `AAAA-MM-JJ`, sans fuseau : il vient tel quel de la liseuse. */
export type Day = string;

const DAY_MS = 86_400_000;

export function toDay(date: Date): Day {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Date locale à minuit, pour l'affichage seulement. */
export function parseDay(day: Day): Date {
  const [year = 0, month = 1, date = 1] = day.slice(0, 10).split('-').map(Number);
  return new Date(year, month - 1, date);
}

/** `day` décalé de `count` jours. */
export function shiftDay(day: Day, count: number): Day {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

/** Les douze mois d'une année : leurs jours, et le nombre de cases vides avant le premier (semaine commençant le lundi). */
export function monthsOf(year: number): Array<{ offset: number; days: Day[] }> {
  return Array.from({ length: 12 }, (_, month) => {
    const first = new Date(Date.UTC(year, month, 1));
    const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const start = first.toISOString().slice(0, 10);
    return { offset: (first.getUTCDay() + 6) % 7, days: Array.from({ length }, (_day, index) => shiftDay(start, index)) };
  });
}

/** Durées, en minutes, à partir desquelles un jour passe au niveau suivant. */
export const LEVEL_MINUTES = [15, 30, 60] as const;

/** 0 : pas de lecture ; puis de 1 à 4. */
export function readingLevel(seconds: number): number {
  if (seconds <= 0) return 0;
  return 1 + LEVEL_MINUTES.filter((minutes) => seconds >= minutes * 60).length;
}
