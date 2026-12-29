import { EPUB, type ResourceData } from '@foliate/epub.js';
import { BlobReader, BlobWriter, configure, ZipReader } from '@foliate/vendor/zip.js';
import { t } from '../i18n/language';
import { decodeText, isProtected, relativeFontSizes, safeMediaType } from './content';
import { messagePage, sanitizeDocument } from './sanitize';
import { BookError } from './status';

/** Les Workers de zip.js sont des `blob:` : la politique de sécurité les refuse, et ils sont inutiles ici. */
configure({ useWebWorkers: false });

export interface OpenedBook {
  book: EPUB;
  /** Texte d'un fichier de l'EPUB, tel quel. À ne jamais afficher. */
  readText: (name: string) => Promise<string | null>;
}

/** Ouvre l'EPUB et branche le nettoyage sur tout ce qui en sortira. */
export async function openBook(file: Blob): Promise<OpenedBook> {
  // Object.groupBy (Chrome 117, Firefox 119, Safari 17.4) est ce que foliate-js demande de plus récent.
  if (!('groupBy' in Object)) {
    throw new BookError(t('reader.oldBrowser'));
  }

  const entries = await new ZipReader(new BlobReader(file)).getEntries().catch(() => {
    throw new BookError(t('reader.damagedFile'));
  });
  const files = new Map(entries.map((entry) => [entry.filename, entry]));
  const loadBlob = async (name: string, type?: string): Promise<Blob | null> =>
    (await files.get(name)?.getData(new BlobWriter(type))) ?? null;
  const loadText = async (name: string): Promise<string | null> => {
    const blob = await loadBlob(name);
    return blob && decodeText(new Uint8Array(await blob.arrayBuffer()));
  };

  if (isProtected(await loadText('META-INF/encryption.xml'))) {
    throw new BookError(t('reader.protected'));
  }

  const book = await new EPUB({
    loadText,
    loadBlob,
    getSize: (name) => files.get(name)?.uncompressedSize ?? 0,
    // Hors HTTPS, le navigateur ne fournit pas SHA-1 : les polices brouillées cèdent la place à celle par défaut.
    ...(crypto.subtle ? {} : { sha1: async () => new Uint8Array(20) }),
  }).init();
  protectBook(book);
  return { book, readText: loadText };
}

function protectBook(book: EPUB): void {
  const { manifest, spine } = book.resources;
  const spineIds = new Set(spine.map((item) => item.idref));
  const pages = new Set<string>();
  for (const item of manifest) {
    const inSpine = spineIds.has(item.id);
    item.mediaType = safeMediaType(item.mediaType, inSpine);
    if (inSpine) pages.add(item.href);
  }

  const scaleFonts = book.rendition.layout !== 'pre-paginated';
  book.transformTarget.addEventListener('data', (event) => {
    const { detail } = event as CustomEvent<ResourceData>;
    const { type, name } = detail;
    if (type === 'text/css') {
      if (scaleFonts) detail.data = Promise.resolve(detail.data).then((css) => (typeof css === 'string' ? relativeFontSizes(css) : css));
      return;
    }
    if (!['application/xhtml+xml', 'text/html', 'image/svg+xml'].includes(type)) return;
    const isPage = pages.has(name);
    const clean = Promise.resolve(detail.data).then(async (data) =>
      sanitizeDocument(typeof data === 'string' ? data : await data.text(), type, { isPage, scaleFonts }),
    );
    detail.data = clean.then(({ data }) => data);
    // `type` peut aussi être une promesse : foliate-js attend les deux.
    (detail as { type: unknown }).type = clean.then((result) => result.type);
  });

  // foliate-js reste bloqué si une page ne se charge pas : elle est remplacée par un message.
  let unreadable: string | null = null;
  for (const section of book.sections) {
    const load = section.load;
    section.load = async () => {
      const url = await load().catch(() => null);
      unreadable ??= URL.createObjectURL(new Blob([messagePage(t('reader.unreadablePart'))], { type: 'application/xhtml+xml' }));
      return url || unreadable;
    };
  }
}
