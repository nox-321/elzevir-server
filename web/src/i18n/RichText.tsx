/** Texte traduit dont les passages `<b>…</b>` sont mis en valeur ; aucune autre balise n'est interprétée. */
export function RichText({ text }: { text: string }) {
  return text.split(/<b>(.*?)<\/b>/).map((part, index) => (index % 2 === 1 ? <strong key={index}>{part}</strong> : part));
}
