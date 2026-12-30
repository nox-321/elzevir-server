import type { DuplicateBook } from './api';

/** Livre proposé à garder : celui qui ne peut pas être retiré, sinon le plus utilisé. Les premiers critères l'emportent. */
export function suggestedKeep(books: readonly DuplicateBook[]): number | null {
  const score = (book: DuplicateBook): number[] => [
    Number(!book.can_remove),
    Number(book.on_device),
    book.progress?.percentage ?? 0,
    book.highlights,
    book.reading_seconds,
    Number(book.has_cover),
  ];
  let best: DuplicateBook | null = null;
  for (const book of books) {
    if (best === null || compare(score(book), score(best)) > 0) best = book;
  }
  return best?.id ?? null;
}

function compare(a: readonly number[], b: readonly number[]): number {
  const index = a.findIndex((value, at) => value !== b[at]);
  return index === -1 ? 0 : (a[index] ?? 0) - (b[index] ?? 0);
}

/** Même ISBN que le livre gardé, mais titre nettement différent : sans doute un autre livre. */
export function isDoubtful(book: DuplicateBook, kept: DuplicateBook | undefined): boolean {
  return kept !== undefined && book.cluster !== kept.cluster;
}

/** Livres à mettre à la corbeille si l'on garde `keep`. Sans choix de l'utilisateur, ceux qui sont douteux restent. */
export function booksToRemove(books: readonly DuplicateBook[], keep: number | null, choices: ReadonlyMap<number, boolean>): DuplicateBook[] {
  const kept = books.find((book) => book.id === keep);
  return books.filter((book) => book.id !== keep && book.can_remove && (choices.get(book.id) ?? !isDoubtful(book, kept)));
}

/** Le livre gardé sera vu de plus de comptes, car l'un des livres écartés l'est. */
export function becomesShared(books: readonly DuplicateBook[], keep: number | null, removed: readonly DuplicateBook[]): boolean {
  const kept = books.find((book) => book.id === keep);
  if (!kept?.can_share || (kept.shared && kept.shared_with === 0)) return false;
  return removed.some(({ shared }) => shared);
}
