import { decodeText } from '../reader/content';

/** Un descripteur d'EPUB pèse quelques dizaines de Ko ; au-delà de ceci, le fichier vient d'on ne sait où. */
const MAX_BYTES = 2 * 1024 * 1024;
const DC = 'http://purl.org/dc/elements/1.1/';
const OPF = 'http://www.idpf.org/2007/opf';

/**
 * Auteurs écrits dans un EPUB, ou `null`. Le fichier vient d'une autre application : on n'en lit que le descripteur, borné, et le résultat
 * n'est affiché que comme du texte.
 */
export async function readEpubAuthor(file: Blob): Promise<string | null> {
  try {
    const { BlobReader, configure, ZipReader } = await import('@foliate/vendor/zip.js');
    configure({ useWebWorkers: false });
    const entries = await new ZipReader(new BlobReader(file)).getEntries();
    const read = async (name: string): Promise<Document | null> => {
      const entry = entries.find(({ filename }) => filename === name);
      if (!entry || entry.uncompressedSize > MAX_BYTES) return null;
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      // La taille annoncée peut mentir : on compte ce qui arrive.
      const writable = new WritableStream<Uint8Array<ArrayBuffer>>({
        write(chunk) {
          size += chunk.length;
          if (size > MAX_BYTES) throw new Error('trop gros');
          chunks.push(chunk.slice());
        },
      });
      await entry.getData({ writable });
      return new DOMParser().parseFromString(decodeText(new Uint8Array(await new Blob(chunks).arrayBuffer())), 'application/xml');
    };
    const container = await read('META-INF/container.xml');
    const path = container?.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
    const creators = [...((path ? await read(path) : null)?.getElementsByTagNameNS(DC, 'creator') ?? [])];
    const authors = creators.filter((creator) => (creator.getAttributeNS(OPF, 'role') ?? 'aut') === 'aut');
    return (authors.length > 0 ? authors : creators).map(({ textContent }) => textContent?.trim()).filter(Boolean).join(', ') || null;
  } catch {
    return null;
  }
}
