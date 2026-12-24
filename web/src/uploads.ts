import { formatPercent } from './format';
import { t } from './i18n/language';

export type UploadState =
  | { kind: 'waiting' }
  | { kind: 'sending'; fraction: number }
  | { kind: 'done'; bookId: number }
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
