export interface FontOptions {
  signature?: number;
  family?: string;
  style?: string;
  /** Rend le contenu unique et ajuste la taille. */
  filler?: Buffer;
  /** Tables à retirer. */
  without?: string[];
  outlines?: 'glyf' | 'CFF ';
}

const TRUETYPE = 0x00010000;
const OPENTYPE = 0x4f54544f;

function nameTable(entries: Array<{ platform: number; language: number; id: number; text: string }>): Buffer {
  const header = Buffer.alloc(6 + entries.length * 12);
  header.writeUInt16BE(entries.length, 2);
  header.writeUInt16BE(header.length, 4);
  const texts: Buffer[] = [];
  let offset = 0;
  entries.forEach(({ platform, language, id, text }, index) => {
    const raw = platform === 1 ? Buffer.from(text, 'latin1') : Buffer.from(text, 'utf16le').swap16();
    [platform, platform === 1 ? 0 : 1, language, id, raw.length, offset].forEach((value, field) =>
      header.writeUInt16BE(value, 6 + index * 12 + field * 2),
    );
    texts.push(raw);
    offset += raw.length;
  });
  return Buffer.concat([header, ...texts]);
}

/** Squelette de police : la structure que vérifie le serveur, sans aucun dessin. */
export function buildFont({ family = 'Essai Plume', style = 'Regular', filler = Buffer.alloc(4), without = [], ...options }: FontOptions = {}): Buffer {
  const outlines = options.outlines ?? 'glyf';
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x5f0f3cf5, 12);
  head.writeUInt16BE(1000, 18);
  const tables: Record<string, Buffer> = {
    cmap: Buffer.alloc(8, 1),
    [outlines]: Buffer.concat([Buffer.alloc(8, 1), filler]),
    head,
    hhea: Buffer.alloc(36, 1),
    hmtx: Buffer.alloc(4, 1),
    ...(outlines === 'glyf' ? { loca: Buffer.alloc(4, 1) } : {}),
    maxp: Buffer.alloc(6, 1),
    name: nameTable([
      { platform: 1, language: 0, id: 1, text: 'Nom Mac' },
      { platform: 3, language: 0x40c, id: 1, text: 'Nom français' },
      { platform: 3, language: 0x409, id: 1, text: family },
      { platform: 3, language: 0x409, id: 2, text: style },
    ]),
  };
  const kept = Object.entries(tables).filter(([tag]) => !without.includes(tag));
  const header = Buffer.alloc(12 + kept.length * 16);
  header.writeUInt32BE(options.signature ?? (outlines === 'glyf' ? TRUETYPE : OPENTYPE), 0);
  header.writeUInt16BE(kept.length, 4);
  let offset = header.length;
  kept.forEach(([tag, data], index) => {
    header.write(tag, 12 + index * 16, 'latin1');
    header.writeUInt32BE(offset, 12 + index * 16 + 8);
    header.writeUInt32BE(data.length, 12 + index * 16 + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...kept.map(([, data]) => data)]);
}
