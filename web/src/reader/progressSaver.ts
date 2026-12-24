import type { ReadingPosition } from '../api';

export interface ProgressSaverOptions {
  send: (position: ReadingPosition, keepalive: boolean) => Promise<void>;
  /** `null` après un enregistrement réussi. */
  onError: (error: unknown) => void;
  /** Attente entre le premier déplacement et l'envoi, en millisecondes. */
  delay?: number;
}

/** Regroupe les enregistrements : un seul envoi à la fois, toujours avec la dernière position connue. */
export class ProgressSaver {
  private pending: ReadingPosition | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sending = false;

  constructor(private readonly options: ProgressSaverOptions) {}

  update(position: ReadingPosition): void {
    this.pending = position;
    this.schedule();
  }

  /** Envoie sans attendre : la page se ferme ou passe en arrière-plan. */
  flush(): void {
    void this.push(true);
  }

  private schedule(): void {
    if (this.timer !== null || this.sending) return;
    this.timer = setTimeout(() => void this.push(false), this.options.delay ?? 4_000);
  }

  private async push(keepalive: boolean): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const position = this.pending;
    if (position === null) return;
    this.pending = null;
    this.sending = true;
    try {
      await this.options.send(position, keepalive);
      this.options.onError(null);
    } catch (error) {
      // Gardée pour le prochain envoi, sauf si une position plus récente l'a remplacée.
      this.pending ??= position;
      this.options.onError(error);
      this.sending = false;
      return;
    }
    this.sending = false;
    if (this.pending !== null) this.schedule();
  }
}
