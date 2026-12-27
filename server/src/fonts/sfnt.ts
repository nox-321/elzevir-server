export type FontFormat = 'ttf' | 'otf';

export interface FontInfo {
  format: FontFormat;
  family: string;
  /** « Regular », « Bold Italic »… */
  style: string;
}

const SIGNATURES: Record<number, FontFormat> = { 0x00010000: 'ttf', 0x4f54544f /* OTTO */: 'otf' };
const HEAD_MAGIC = 0x5f0f3cf5;
const HEADER_SIZE = 12;
const TABLE_RECORD_SIZE = 16;
const NAME_RECORD_SIZE = 12;
const MAX_TABLES = 100;
const MAX_NAME = 100;
const ENGLISH_US = 0x409;

const REQUIRED_TABLES = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name'];

/** Tables de la police ; `null` si l'une sort du fichier ou figure deux fois. */
function readTables(data: Buffer): Map<string, Buffer> | null {
  const count = data.readUInt16BE(4);
  if (count === 0 || count > MAX_TABLES || HEADER_SIZE + count * TABLE_RECORD_SIZE > data.length) return null;
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    const record = HEADER_SIZE + i * TABLE_RECORD_SIZE;
    const tag = data.toString('latin1', record, record + 4);
    const start = data.readUInt32BE(record + 8);
    const end = start + data.readUInt32BE(record + 12);
    if (end > data.length || tables.has(tag)) return null;
    tables.set(tag, data.subarray(start, end));
  }
  return tables;
}

function clean(text: string): string {
  return text
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, MAX_NAME)
    .trim();
}

/** Textes de la table des noms : identifiant → texte, en anglais s'il existe. */
function readNames(table: Buffer): Map<number, string> {
  const names = new Map<number, string>();
  if (table.length < 6) return names;
  const count = table.readUInt16BE(2);
  const storage = table.readUInt16BE(4);
  const ranks = new Map<number, number>();
  for (let i = 0; i < count && 6 + (i + 1) * NAME_RECORD_SIZE <= table.length; i += 1) {
    const record = 6 + i * NAME_RECORD_SIZE;
    const platform = table.readUInt16BE(record);
    const id = table.readUInt16BE(record + 6);
    const length = table.readUInt16BE(record + 8);
    const start = storage + table.readUInt16BE(record + 10);
    if (platform > 3 || platform === 2 || start + length > table.length) continue;
    const raw = table.subarray(start, start + length);
    // Plate-forme 1 (Mac) : un octet par caractère. Unicode et Windows : UTF-16, octet fort en tête.
    const text = clean(platform === 1 ? raw.toString('latin1') : Buffer.from(raw.subarray(0, length & ~1)).swap16().toString('utf16le'));
    const rank = platform === 3 ? (table.readUInt16BE(record + 4) === ENGLISH_US ? 0 : 1) : platform === 0 ? 2 : 3;
    if (text !== '' && rank < (ranks.get(id) ?? Infinity)) {
      names.set(id, text);
      ranks.set(id, rank);
    }
  }
  return names;
}

/**
 * Police TrueType ou OpenType reconnue à son contenu : signature, tables obligatoires entières, nom de famille. `null` pour
 * tout autre fichier, collections (`ttcf`) et polices web comprises. Le module de la liseuse l'essaie avant de l'installer.
 */
export function readFont(data: Buffer): FontInfo | null {
  if (data.length < HEADER_SIZE) return null;
  const format = SIGNATURES[data.readUInt32BE(0)];
  if (format === undefined) return null;
  const tables = readTables(data);
  if (!tables || REQUIRED_TABLES.some((tag) => !tables.get(tag)?.length)) return null;
  const has = (tag: string): boolean => Boolean(tables.get(tag)?.length);
  if (!(has('glyf') && has('loca')) && !has('CFF ') && !has('CFF2')) return null;

  const head = tables.get('head');
  if (!head || head.length < 54 || head.readUInt32BE(12) !== HEAD_MAGIC) return null;
  const unitsPerEm = head.readUInt16BE(18);
  if (unitsPerEm < 16 || unitsPerEm > 16_384) return null;

  // 16 et 17 : famille et style complets ; 1 et 2 n'admettent que quatre styles par famille.
  const names = readNames(tables.get('name') ?? Buffer.alloc(0));
  const family = names.get(16) ?? names.get(1);
  if (family === undefined) return null;
  return { format, family, style: names.get(17) ?? names.get(2) ?? 'Regular' };
}
