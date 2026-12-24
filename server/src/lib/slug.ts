const MAX_PART = 80;
const MAX_FILE_BASE = 180;

const TRANSLITERATIONS: Record<string, string> = {
  œ: 'oe',
  Œ: 'OE',
  æ: 'ae',
  Æ: 'AE',
  ß: 'ss',
  ø: 'o',
  Ø: 'O',
  đ: 'd',
  Đ: 'D',
  ł: 'l',
  Ł: 'L',
  ð: 'd',
  Ð: 'D',
  þ: 'th',
  Þ: 'Th',
};

/** Translittère en ASCII, retire les caractères interdits dans un nom de fichier et compacte les espaces. */
export function sanitizeFilePart(value: string): string {
  const transliterated = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[œŒæÆßøØđĐłŁðÐþÞ]/g, (char) => TRANSLITERATIONS[char] ?? '')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[^\x20-\x7e]/g, ' ');
  return transliterated
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, MAX_PART)
    .trim();
}

export function formatSeriesIndex(index: number): string {
  const integer = Math.floor(index);
  const fraction = index - integer;
  const head = String(integer).padStart(2, '0');
  if (fraction === 0) return head;
  return `${head}.${String(Math.round(fraction * 10))}`;
}

/**
 * Produit un slug URL stable : minuscules, accents translittérés (`é` → `e`), caractères hors `[a-z0-9]`
 * remplacés par `-`, tirets compactés, sans tiret aux extrémités, longueur maximale 80.
 */
export function slugify(value: string): string {
  const slug = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[œŒæÆßøØđĐłŁðÐþÞ]/g, (char) => TRANSLITERATIONS[char] ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_PART)
    .replace(/-+$/g, '');
  return slug || 'sans-nom';
}

export interface SluggedItem<T> {
  slug: string;
  item: T;
}

/**
 * Attribue un slug unique et déterministe à chaque élément (suffixe `-2`, `-3`, … en cas de collision).
 * L'ordre d'entrée doit être déterministe pour garantir la stabilité des slugs.
 */
export function assignUniqueSlugs<T>(items: T[], getLabel: (item: T) => string): SluggedItem<T>[] {
  const used = new Set<string>();
  return items.map((item) => {
    const base = slugify(getLabel(item));
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      const tag = `-${suffix}`;
      const head = base.slice(0, MAX_PART - tag.length).replace(/-+$/g, '') || 's';
      candidate = `${head}${tag}`;
      suffix += 1;
    }
    used.add(candidate);
    return { slug: candidate, item };
  });
}

export interface FileNameInput {
  firstAuthorFileAs: string | null;
  series: string | null;
  seriesIndex: number | null;
  title: string;
}

/**
 * Construit le nom de base (sans extension) `Nom, Prénom - Série 01 - Titre`.
 * Les parties vides sont omises ; l'auteur absent devient « Inconnu ».
 */
export function buildFileBaseName(input: FileNameInput): string {
  const author = sanitizeFilePart(input.firstAuthorFileAs ?? '') || 'Inconnu';
  const title = sanitizeFilePart(input.title) || 'Sans titre';
  const parts = [author];
  const series = input.series ? sanitizeFilePart(input.series) : '';
  if (series) {
    const index = input.seriesIndex !== null && Number.isFinite(input.seriesIndex) ? ` ${formatSeriesIndex(input.seriesIndex)}` : '';
    parts.push(`${series}${index}`);
  }
  parts.push(title);
  const joined = parts.join(' - ');
  return joined.length > MAX_FILE_BASE ? joined.slice(0, MAX_FILE_BASE).trim() : joined;
}
