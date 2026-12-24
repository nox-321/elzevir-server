/** Barre décorative : le texte voisin ou `label` porte l'information. */
export function ProgressBar({ fraction, label }: { fraction: number; label?: string }) {
  const width = `${Math.min(100, Math.max(0, fraction * 100))}%`;
  return (
    <div className="progress" {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <div className="progress-fill" style={{ width }} />
    </div>
  );
}
