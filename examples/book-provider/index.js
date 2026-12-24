// Module d'exemple pour Elzevir : un panneau où chercher un livre et l'ajouter (`api: 2`).
//
// Aucun réseau : le catalogue est fait de trois livres inventés, dont l'EPUB est fabriqué en mémoire. Un vrai module
// remplacerait `search` et `buildEpub` par des demandes à sa source, avec un délai (`AbortSignal.timeout`).

import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32 } from 'node:zlib';

const CATALOG = [
  { id: 'phare', title: 'Le Phare de papier', author: 'Autrice Exemple', color: '#3142c4', text: 'Il était une fois un phare en papier.' },
  { id: 'jardin', title: 'Un jardin en exemple', author: 'Auteur Exemple', color: '#146b45', text: 'Le jardin ne poussait que dans les exemples.' },
  { id: 'horloge', title: "L'Horloge & le Vent", author: 'Autrice Exemple', color: '#a81f2d', text: 'Le vent remontait l’horloge chaque matin.' },
];

/** Erreur montrée à l'utilisateur : son `status` devient celui de la réponse. */
const refusal = (status, message) => Object.assign(new Error(message), { status });

const normalize = (text) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

const escapeXml = (text) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** Le panneau ne peut afficher aucune image distante : une couverture voyage dans le JSON, en `data:`. */
function coverUrl({ title, color }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 90"><rect width="60" height="90" fill="${color}"/><text x="30" y="56" font-family="serif" font-size="32" fill="#fff" text-anchor="middle">${escapeXml(title[0])}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function search(query) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return CATALOG.filter(({ title, author }) => words.every((word) => normalize(`${title} ${author}`).includes(word)));
}

/** Zip sans compression. La date est fixe : le même livre donne le même fichier, reconnu s'il est ajouté deux fois. */
function zip(files) {
  const DATE = 0x21; // 1er janvier 1980
  const UTF8 = 0x0800;
  const bodies = [];
  const listing = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(content);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // version requise
    common.writeUInt16LE(UTF8, 2);
    common.writeUInt16LE(DATE, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    listing.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, nameBytes);
    const body = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, nameBytes, data]);
    bodies.push(body);
    offset += body.length;
  }
  const directory = Buffer.concat(listing);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...bodies, directory, end]);
}

function buildEpub({ id, title, author, text }) {
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
  const page = (body, attributes = '') =>
    `${xml}<html xmlns="http://www.w3.org/1999/xhtml"${attributes}><head><title>${escapeXml(title)}</title></head><body>${body}</body></html>`;
  return zip([
    ['mimetype', 'application/epub+zip'],
    [
      'META-INF/container.xml',
      `${xml}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    ],
    [
      'content.opf',
      `${xml}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:example:${id}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:language>fr</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="text" href="text.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="text"/></spine>
</package>`,
    ],
    ['nav.xhtml', page('<nav epub:type="toc"><ol><li><a href="text.xhtml">Texte</a></li></ol></nav>', ' xmlns:epub="http://www.idpf.org/2007/ops"')],
    ['text.xhtml', page(`<h1>${escapeXml(title)}</h1><p>${escapeXml(text)}</p>`)],
  ]);
}

async function add(ctx, id) {
  const book = CATALOG.find((candidate) => candidate.id === id);
  if (!book) throw refusal(404, 'Livre inconnu.');
  const file = path.join(ctx.tmpDir, `${randomUUID()}.epub`);
  try {
    await writeFile(file, buildEpub(book));
    const result = await ctx.addBook({ path: file, name: `${book.title}.epub` });
    if (result.status === 'added') ctx.log(`Ajouté : ${book.title}`);
    return result;
  } finally {
    // `addBook` supprime ce qu'il reçoit ; reste le cas où il n'a pas été atteint.
    await rm(file, { force: true });
  }
}

export default {
  start() {},

  routes(router, ctx) {
    router.get('/search', (req) => ({
      results: search(req.query.q ?? '').map((book) => ({ id: book.id, title: book.title, author: book.author, cover: coverUrl(book) })),
    }));
    router.post('/add', (req) => add(ctx, req.body?.id));
  },
};
