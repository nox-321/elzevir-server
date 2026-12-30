import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

/** Doublons, tomes manquants et liseuses du front : modules purs de `web/`, chargés comme dans `web-ui.test.ts`. */
const load = (path: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/${path}.ts`, import.meta.url))).href);

let duplicates: any;
let series: any;
let backups: any;

beforeAll(async () => {
  [duplicates, series, backups] = await Promise.all([load('duplicates'), load('series'), load('backups')]);
});

const book = (id: number, change: object = {}) => ({
  id,
  can_remove: true,
  on_device: false,
  progress: null,
  highlights: 0,
  reading_seconds: 0,
  has_cover: false,
  shared: false,
  shared_with: 0,
  can_share: true,
  shared_elsewhere: false,
  cluster: 0,
  ...change,
});

describe('choix du livre à garder', () => {
  it('propose le livre qui ne peut pas être retiré, puis celui qui est sur la liseuse, puis le plus lu', () => {
    expect(duplicates.suggestedKeep([])).toBeNull();
    expect(duplicates.suggestedKeep([book(1), book(2)])).toBe(1);
    expect(duplicates.suggestedKeep([book(1), book(2, { progress: { percentage: 0.4 } })])).toBe(2);
    expect(duplicates.suggestedKeep([book(1, { on_device: true }), book(2, { progress: { percentage: 0.4 } })])).toBe(1);
    expect(duplicates.suggestedKeep([book(1, { on_device: true, highlights: 9 }), book(2, { can_remove: false })])).toBe(2);
  });

  it('n’écarte ni le livre gardé, ni ceux laissés de côté, ni ceux d’un autre compte', () => {
    const books = [book(1), book(2), book(3), book(4, { can_remove: false })];
    const removed = duplicates.booksToRemove(books, 1, new Map([[3, false]]));
    expect(removed.map(({ id }: { id: number }) => id)).toEqual([2]);
  });

  it('ne propose pas d’office un livre au même ISBN mais au titre différent', () => {
    const books = [book(1), book(2), book(3, { cluster: 2 })];
    const removed = (keep: number, choices: Array<[number, boolean]> = []) =>
      duplicates.booksToRemove(books, keep, new Map(choices)).map(({ id }: { id: number }) => id);
    expect(removed(1)).toEqual([2]);
    expect(removed(3)).toEqual([]);
    expect(removed(1, [[3, true]])).toEqual([2, 3]);
    expect([1, 2, 3].map((id) => duplicates.isDoubtful(books[id - 1], books[0]))).toEqual([false, false, true]);
    expect(duplicates.isDoubtful(books[2], undefined)).toBe(false);
  });

  it('annonce le partage que la fusion étend', () => {
    const [kept, shared] = [book(1), book(2, { shared: true })];
    expect(duplicates.becomesShared([kept, shared], 1, [shared])).toBe(true);
    expect(duplicates.becomesShared([kept, shared], 2, [kept])).toBe(false);
    expect(duplicates.becomesShared([book(1, { shared: true }), shared], 1, [shared])).toBe(false);
  });
});

describe('tomes manquants', () => {
  it('écrit les suites et compte les tomes', () => {
    const missing = [
      [2, 2],
      [5, 7],
    ];
    expect(series.formatGaps(missing)).toBe('2, 5 à 7');
    expect(series.countGaps(missing)).toBe(4);
  });
});

describe('liseuses connues', () => {
  it('ajoute celles qui n’ont qu’un accès, sans doubler les autres', () => {
    const access = (id: string | null, name: string) => ({ id: 1, name, model: 'Kobo', device_id: id, created_at: 10, last_used_at: null });
    const inventory = { id: 1, device: 'Kobo', device_id: 'aaa', name: 'Salon', model: 'Kobo', received_at: 50 };
    const groups = backups.groupBackupsByDevice([], [inventory], [access('aaa', 'Salon'), access('bbb', 'Sac'), access(null, 'Ancienne')]);
    expect(groups.map(({ name, paired, last_activity: last }: any) => [name, paired, last])).toEqual([
      ['Salon', true, 50],
      ['Sac', true, 10],
    ]);
  });
});
