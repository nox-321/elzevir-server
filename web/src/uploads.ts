import type { BookFormat, ProbableDuplicate } from './api';
import { formatPercent } from './format';
import { t } from './i18n/language';

export type UploadState =
  | { kind: 'waiting' }
  | { kind: 'sending'; fraction: number }
  | { kind: 'done'; bookId: number; duplicate: ProbableDuplicate | null }
  /** `bookId` : livre déjà présent dans la bibliothèque. */
  | { kind: 'error'; message: string; bookId: number | null };

export interface UploadItem {
  id: number;
  fileName: string;
  state: UploadState;
}

export function isEpubName(fileName: string): boolean {
  return /\.epub$/i.test(fileName);
}

/** Tailles maximales du serveur, en Mo. */
const MAX_MEGABYTES: Record<BookFormat, number> = { epub: 100, cbz: 300 };

/** Raison de ne pas envoyer un fichier, d'après son nom et sa taille ; `null` s'il peut l'être. Le serveur vérifie son contenu. */
export function refusalReason(fileName: string, size: number): string | null {
  if (/\.cbr$/i.test(fileName)) return t('uploads.cbr');
  const format = isEpubName(fileName) ? 'epub' : /\.cbz$/i.test(fileName) ? 'cbz' : null;
  if (format === null) return t('uploads.unsupported');
  const max = MAX_MEGABYTES[format];
  return size > max * 1024 * 1024 ? t('error.fileTooLarge', { max }) : null;
}

export function uploadLabel(state: UploadState): string {
  switch (state.kind) {
    case 'waiting':
      return t('uploads.waiting');
    case 'sending':
      // Une fois le fichier reçu, le serveur doit encore l'analyser et l'enregistrer.
      if (state.fraction >= 1) return t('uploads.processing');
      return t('uploads.sending', { percent: formatPercent(Math.floor(state.fraction * 100)) });
    case 'done':
      return t('uploads.done');
    case 'error':
      return state.message;
  }
}

/** Part de la barre remplie, de 0 à 1. */
export function uploadFraction(state: UploadState): number {
  if (state.kind === 'done') return 1;
  return state.kind === 'sending' ? Math.min(1, state.fraction) : 0;
}

/** « 2 livres ajoutés, 1 fichier refusé ». */
export function uploadSummary(items: readonly UploadItem[]): string {
  const count = (kind: UploadState['kind']) => items.filter((item) => item.state.kind === kind).length;
  const added = t('uploads.added', { count: count('done') });
  const refused = t('uploads.refused', { count: count('error') });
  if (count('error') === 0) return added;
  return count('done') === 0 ? refused : t('uploads.addedAndRefused', { added, refused });
}
