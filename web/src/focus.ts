/** Donne le focus après le rendu : l'élément visé vient souvent d'apparaître. */
export function focusById(id: string): void {
  window.requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true }));
}
