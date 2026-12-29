import type { ComicState, ReadingState } from '../api';

/** Position de lecture qui n'est pas encore arrivée au serveur. */
export interface Pending {
  position: unknown;
  /** Quand elle a été prise, à l'horloge de ce navigateur, en millisecondes. */
  read_at: number;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const KEY = 'elzevir.offline.positions';

interface Saved {
  account: number;
  positions: Record<string, Pending>;
}

/** Une position plus récente que cela est envoyée comme venant d'être prise : elle ne peut être prise pour une plus ancienne. */
const FRESH_MS = 10_000;

/** Positions en attente, par compte, dans `localStorage` : écrites avant l'envoi, elles survivent à une page fermée hors ligne. */
export class PendingPositions {
  constructor(private readonly store: Store) {}

  private read(account: number): Saved['positions'] {
    try {
      const saved = JSON.parse(this.store.getItem(KEY) ?? 'null') as Saved | null;
      return saved?.account === account ? saved.positions : {};
    } catch {
      return {};
    }
  }

  private write(account: number, positions: Saved['positions']): void {
    try {
      if (Object.keys(positions).length === 0) this.store.removeItem(KEY);
      else this.store.setItem(KEY, JSON.stringify({ account, positions } satisfies Saved));
    } catch {
      // Plus de place, ou navigation privée : l'envoi direct reste possible.
    }
  }

  get(account: number, book: number): Pending | null {
    return this.read(account)[book] ?? null;
  }

  books(account: number): number[] {
    return Object.keys(this.read(account)).map(Number);
  }

  set(account: number, book: number, pending: Pending): void {
    this.write(account, { ...this.read(account), [book]: pending });
  }

  /** `sent` : ce qui vient d'être envoyé ; une position prise depuis reste en attente. */
  remove(account: number, book: number, sent?: Pending): void {
    const { [book]: current, ...others } = this.read(account);
    if (current && (sent === undefined || current.read_at === sent.read_at)) this.write(account, others);
  }

  /** `account` : celles d'un autre compte s'en vont, les siennes restent. */
  clear(account?: number): void {
    if (account === undefined || Object.keys(this.read(account)).length === 0) this.store.removeItem(KEY);
  }
}

/** Secondes écoulées depuis que la position a été prise ; `0` si c'est à l'instant. */
export function ageOf({ read_at: readAt }: Pending, now: number): number {
  const elapsed = now - readAt;
  return elapsed < FRESH_MS ? 0 : Math.floor(elapsed / 1000);
}

/** État de lecture, avec la position prise ici que le serveur n'a pas encore. Celle d'une liseuse, plus récente, l'emporte ensuite. */
export function withPending<State extends ReadingState | ComicState>(state: State, pending: Pending | null): State {
  return pending ? { ...state, web: { ...(pending.position as object), updated_at: Math.floor(pending.read_at / 1000) } } : state;
}
