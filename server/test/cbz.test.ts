import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZipFile } from 'yazl';
import { comparePages, detectFormat, inspectCbz } from '../src/cbz/archive.js';
import { readComicMetadata, titleFromFileName } from '../src/cbz/metadata.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, createTestContext, type TestContext } from './helpers/context.js';
import { PNG_1X1, buildEpub } from './helpers/epub-fixture.js';

function zip(entries: Record<string, Buffer | string>): Promise<Buffer> {
  const archive = new ZipFile();
  for (const [name, content] of Object.entries(entries)) archive.addBuffer(Buffer.from(content), name);
  archive.end();
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
}

const COMIC_INFO = `<?xml version="1.0"?><ComicInfo><Title>Âme rouge</Title><Series>Blacksad</Series><Number>3</Number>
<Writer>Juan Díaz Canales</Writer><Penciller>Juanjo Guarnido</Penciller><Manga>YesAndRightToLeft</Manga></ComicInfo>`;

describe('Bandes dessinées CBZ : lecture des fichiers', () => {
  let folder: string;

  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'cbz-'));
  });

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  async function file(name: string, content: Buffer) {
    const target = path.join(folder, name);
    await writeFile(target, content);
    return target;
  }

  it('reconnaît le format au contenu et refuse le RAR', async () => {
    expect(await detectFormat(await file('a', await buildEpub()), 'livre.cbz')).toBe('epub');
    expect(await detectFormat(await file('b', await zip({ '1.png': PNG_1X1 })), 'bd.cbz')).toBe('cbz');
    await expect(detectFormat(await file('c', Buffer.from('Rar!\x1a\x07\x00', 'latin1')), 'bd.cbz')).rejects.toMatchObject({ status: 415 });
  });

  it('range les pages en ordre naturel', () => {
    expect(['10.png', '2.png', 'a/1.png', '1.png'].sort(comparePages)).toEqual(['1.png', '2.png', '10.png', 'a/1.png']);
  });

  it('prend la première page comme couverture et ignore les fichiers système', async () => {
    const content = await inspectCbz(await file('d', await zip({ '__MACOSX/0.png': PNG_1X1, '2.png': PNG_1X1, 'ComicInfo.xml': COMIC_INFO })));
    expect(content.cover?.extension).toBeDefined();
    expect(content.comicInfo?.toString()).toBe(COMIC_INFO);
  });

  it('refuse une archive sans image ou faite surtout d’autre chose', async () => {
    await expect(inspectCbz(await file('e', await zip({ 'a.txt': 'x' })))).rejects.toThrow();
    await expect(inspectCbz(await file('f', await zip({ '1.png': 'pas une image' })))).rejects.toThrow();
    await expect(inspectCbz(await file('g', await zip({ '1.png': PNG_1X1, 'a.exe': 'x', 'b.exe': 'x' })))).rejects.toThrow();
  });

  it('lit ComicInfo.xml, et le nom du fichier à défaut', () => {
    const { book, readingDirection } = readComicMetadata(Buffer.from(COMIC_INFO), 'n.cbz');
    expect(book).toMatchObject({ title: 'Âme rouge', series: 'Blacksad', seriesIndex: 3 });
    expect(book.authors.map((author) => (typeof author === 'string' ? author : author.name))).toHaveLength(2);
    expect(readingDirection).toBe('rtl');
    expect(titleFromFileName('Blacksad v03 (2005) [Scan].cbz')).toBe('Blacksad Tome 03');
    expect(titleFromFileName('Blacksad_03.cbz')).toBe('Blacksad - Tome 03');
  });

  it('ignore un ComicInfo.xml avec DOCTYPE', () => {
    const hostile = `<!DOCTYPE x [<!ENTITY a "b">]>${COMIC_INFO.replace('<?xml version="1.0"?>', '')}`;
    expect(readComicMetadata(Buffer.from(hostile), 'Autre.cbz').book.title).toBe('Autre');
  });
});

describe('Bandes dessinées CBZ : serveur', () => {
  let context: TestContext;
  let admin: ApiClient;
  let comic: Buffer;
  let id: number;

  beforeAll(async () => {
    context = await createTestContext({ TRUST_PROXY: '1' });
    admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    comic = await zip({ '1.png': PNG_1X1, 'ComicInfo.xml': COMIC_INFO });
    id = ((await admin.upload(comic, 'blacksad.cbz')).body as { id: number }).id;
  });

  afterAll(async () => {
    await context.close();
  });

  const stored = () => context.db.prepare<[number], { format: string; file_path: string }>('SELECT format, file_path FROM books WHERE id = ?').get(id)!;

  async function opds(extension: string) {
    const response = await fetch(`${context.baseUrl}/opds/download/${id}.${extension}`, {
      headers: { authorization: `Basic ${Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString('base64')}`, 'x-forwarded-proto': 'https' },
    });
    return { status: response.status, type: response.headers.get('content-type'), data: Buffer.from(await response.arrayBuffer()) };
  }

  it('range la bande dessinée et la distribue telle quelle', async () => {
    expect(stored().format).toBe('cbz');
    await admin.request('PATCH', `/api/books/${id}/sync`, { json: { enabled: true } });
    expect((await opds('epub')).status).toBe(404);
    const download = await opds('cbz');
    expect(download).toMatchObject({ status: 200, type: 'application/vnd.comicbook+zip' });
    expect(download.data.equals(comic)).toBe(true);
  });

  it('prolonge le fichier, sans en changer le début, quand la fiche change', async () => {
    const before = await readFile(path.join(context.config.booksDir, stored().file_path));
    expect((await admin.request('PATCH', `/api/books/${id}`, { json: { title: 'Autre titre' } })).status).toBe(200);
    const after = await readFile(path.join(context.config.booksDir, stored().file_path));
    expect(after.length).toBeGreaterThan(before.length);
    expect(after.subarray(0, before.length).equals(before)).toBe(true);
  });

  it('ne propose pas la recherche de métadonnées', async () => {
    expect((await admin.request('POST', `/api/books/${id}/enrich`, { json: {} })).status).toBe(409);
    expect((await admin.request('GET', `/api/books/${id}/enrich/cover?source=openlibrary`)).status).toBe(409);
  });
});
