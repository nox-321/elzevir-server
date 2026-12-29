import type { Book, Share } from './api';
import { t } from './i18n/language';
import type { MessageKey } from './i18n/messages';

/** `private` : chacun ses livres, partagés un par un. `shared` : une seule bibliothèque pour tous les comptes. */
export type LibraryMode = 'private' | 'shared';

type SharingKey = Extract<MessageKey, `sharing.${string}`>;

export type SharingInfo = Pick<Book, 'can_edit' | 'can_share' | 'can_delete' | 'shared' | 'shared_with' | 'shared_elsewhere'>;

/** Livre reçu d'un autre compte : le seul cas où l'on voit un livre sans pouvoir modifier sa fiche. */
export function isReceived(book: Pick<Book, 'can_edit'>): boolean {
  return !book.can_edit;
}

/** Ce que la mise à la corbeille change pour les autres comptes, ou pour soi ; `null` si rien de particulier. */
export function trashConsequence(book: SharingInfo): SharingKey | null {
  // Dans la bibliothèque commune, il n'y a jamais rien à partager.
  if (!book.can_share) return 'sharing.trashCommon';
  if (book.shared_elsewhere) return 'sharing.trashStays';
  return book.shared ? 'sharing.trashHidden' : null;
}

export type ShareScope = 'none' | 'all' | 'chosen';

export function sameShare(a: Share, b: Share): boolean {
  if (a === 'all' || b === 'all') return a === b;
  return a.length === b.length && a.every((id) => b.includes(id));
}

export function shareScope(share: Share): ShareScope {
  if (share === 'all') return 'all';
  return share.length > 0 ? 'chosen' : 'none';
}

export function unshareConsequence(book: SharingInfo): SharingKey {
  return book.shared_elsewhere ? 'sharing.unshareStays' : 'sharing.unshareHidden';
}

/** Message après un partage. */
export function shareMessage(title: string, share: Share): string {
  if (share === 'all') return t('book.shared', { title });
  return share.length > 0 ? t('book.sharedChosen', { title, count: share.length }) : t('book.unshared', { title });
}

/** « Partagé avec 2 comptes choisis. » */
export function givenTo({ shared_with: count }: Pick<Book, 'shared_with'>): string {
  return count > 0 ? t('detail.givenChosen', { count }) : t('detail.given');
}
