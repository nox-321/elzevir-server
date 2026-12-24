import { ZipFile } from 'yazl';

export const OPF_PATH = 'OEBPS/content.opf';

/** PNG 1×1 valide. */
export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

/** Nœuds que la normalisation ne doit jamais toucher. */
export const UNTOUCHED_OPF_FRAGMENTS = [
  '<dc:subject>Science-fiction &amp; fantasy</dc:subject>',
  '<dc:contributor opf:role="trl">Traducteur "X"</dc:contributor>',
  '<!-- Commentaire à conserver -->',
  '<meta name="cover" content="cover-img"/>',
  '<meta name="custom" content="valeur &quot;spéciale&quot;"/>',
  '<dc:publisher>Pocket</dc:publisher>',
  '<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>',
  '<itemref idref="ch1"/>',
];

export interface FixtureOptions {
  title?: string | null;
  creators?: string[];
  language?: string;
  isbn?: string;
  /** Série déjà déclarée dans l'OPF (forme Calibre). */
  series?: { name: string; index: number };
  version?: '2.0' | '3.0';
  withCover?: boolean;
  /** Place `mimetype` en dernier (EPUB mal formé mais lisible) dans l'archive d'entrée. */
  mimetypeLast?: boolean;
  mimetype?: string;
  omitContainer?: boolean;
  /** Texte du chapitre : permet de produire des EPUB distincts. */
  chapterText?: string;
}

export function buildOpf(options: FixtureOptions = {}): string {
  const {
    title = 'DUNE - TOME 3 LES ENFANTS DE DUNE (French Edition)',
    creators = ['FRANK HERBERT'],
    language = 'fra',
    isbn = '978-0-306-40615-7',
    series,
    version = '2.0',
    withCover = true,
  } = options;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<package xmlns="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="BookId">`,
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">',
  ];
  if (title !== null) lines.push(`    <dc:title>${title}</dc:title>`);
  for (const creator of creators) lines.push(`    <dc:creator opf:role="aut">${creator}</dc:creator>`);
  lines.push(
    '    <dc:contributor opf:role="trl">Traducteur "X"</dc:contributor>',
    `    <dc:language>${language}</dc:language>`,
    '    <dc:identifier id="BookId" opf:scheme="UUID">urn:uuid:12345678-1234-1234-1234-123456789abc</dc:identifier>',
    `    <dc:identifier opf:scheme="ISBN">${isbn}</dc:identifier>`,
    '    <dc:publisher>Pocket</dc:publisher>',
    '    <dc:date>2019-05-02T10:00:00+00:00</dc:date>',
    '    <dc:subject>Science-fiction &amp; fantasy</dc:subject>',
    '    <!-- Commentaire à conserver -->',
    '    <meta name="custom" content="valeur &quot;spéciale&quot;"/>',
  );
  if (series) {
    lines.push(
      `    <meta name="calibre:series" content="${series.name}"/>`,
      `    <meta name="calibre:series_index" content="${series.index}"/>`,
    );
  }
  if (withCover) lines.push('    <meta name="cover" content="cover-img"/>');
  lines.push(
    '  </metadata>',
    '  <manifest>',
    '    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>',
    withCover ? '    <item id="cover-img" href="images/cover.png" media-type="image/png"/>' : '',
    '  </manifest>',
    '  <spine>',
    '    <itemref idref="ch1"/>',
    '  </spine>',
    '</package>',
    '',
  );
  return lines.filter((line, index) => line !== '' || index === lines.length - 1).join('\n');
}

/** Construit un EPUB en mémoire (le `mimetype` est volontairement ajouté en dernier si demandé). */
export async function buildEpub(options: FixtureOptions = {}): Promise<Buffer> {
  const zip = new ZipFile();
  const addMimetype = (): void => {
    zip.addBuffer(Buffer.from(options.mimetype ?? 'application/epub+zip'), 'mimetype', { compress: options.mimetypeLast === true });
  };
  if (!options.mimetypeLast) addMimetype();
  if (!options.omitContainer) {
    zip.addBuffer(
      Buffer.from(
        `<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n<rootfiles><rootfile full-path="${OPF_PATH}" media-type="application/oebps-package+xml"/></rootfiles>\n</container>`,
      ),
      'META-INF/container.xml',
    );
  }
  zip.addBuffer(Buffer.from(buildOpf(options)), OPF_PATH);
  zip.addBuffer(
    Buffer.from(`<html xmlns="http://www.w3.org/1999/xhtml"><body><p>${options.chapterText ?? 'Chapitre un'}</p></body></html>`),
    'OEBPS/ch1.xhtml',
    { compress: false },
  );
  if (options.withCover ?? true) zip.addBuffer(PNG_1X1, 'OEBPS/images/cover.png', { compress: false });
  if (options.mimetypeLast) addMimetype();
  zip.end();

  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
