import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestEpub } from '../src/epub/ingest.js';
import { slugify } from '../src/lib/slug.js';
import { OPDS_ACQ_TYPE, OPDS_NAV_TYPE, OPENSEARCH_TYPE } from '../src/opds/xml.js';
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  MEMBER_PASSWORD,
  MEMBER_USER,
  createTestContext,
  stageUpload,
  type TestContext,
} from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

interface XmlLink {
  '@_rel': string;
  '@_href': string;
  '@_type'?: string;
  '@_length'?: string;
}

interface XmlAuthor {
  name: string;
}

interface XmlEntry {
  id: string;
  title: string;
  updated: string;
  content?: string | { '#text': string; '@_type'?: string };
  summary?: string | { '#text': string; '@_type'?: string };
  author?: XmlAuthor[];
  'dc:language'?: string;
  'dc:publisher'?: string;
  'dc:identifier'?: string;
  'dc:issued'?: string;
  link?: XmlLink[];
}

interface XmlFeed {
  id: string;
  title: string;
  updated: string;
  link?: XmlLink[];
  entry?: XmlEntry[];
}

interface ParsedFeedDoc {
  feed: XmlFeed;
}

interface ParsedOpenSearchDoc {
  OpenSearchDescription: {
    ShortName: string;
    Url: { '@_type': string; '@_template': string };
  };
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  isArray: (tagName) => tagName === 'entry' || tagName === 'link' || tagName === 'author',
});

function parseFeed(xml: string): XmlFeed {
  expect(XMLValidator.validate(xml)).toBe(true);
  const parsed = xmlParser.parse(xml) as ParsedFeedDoc;
  expect(parsed.feed).toBeDefined();
  return parsed.feed;
}

function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

function md5Buffer(data: Buffer): string {
  return createHash('md5').update(data).digest('hex');
}

describe('Catalogue OPDS 1.2', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext({ TRUST_PROXY: '1', OPDS_ALLOW_HTTP: 'false' });
  });

  afterAll(async () => {
    await context.close();
  });

  /**
   * Depuis le flag « Synchroniser », les flux OPDS n'exposent que les livres cochés.
   * Ces tests portent sur la mécanique OPDS (isolation, tri, pagination, échappement) :
   * leurs fixtures sont donc marquées synchronisées, sans toucher aux assertions.
   */
  async function ingestEpubSynced(...args: Parameters<typeof ingestEpub>) {
    const book = await ingestEpub(...args);
    context.books.setSyncEnabled(args[1].ownerId, book.id, true);
    return book;
  }

  function opdsFetch(
    urlPath: string,
    options: {
      user?: string | null;
      password?: string;
      https?: boolean;
      method?: string;
      redirect?: 'follow' | 'error' | 'manual';
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (options.https !== false) headers['x-forwarded-proto'] = 'https';
    if (options.user !== null) {
      headers['authorization'] = basicAuth(options.user ?? ADMIN_USER, options.password ?? ADMIN_PASSWORD);
    }
    return fetch(`${context.baseUrl}${urlPath}`, {
      method: options.method ?? 'GET',
      headers,
      ...(options.redirect ? { redirect: options.redirect } : {}),
    });
  }

  it('1. refuse sans en-tête Basic ou avec mauvais identifiants (401 + WWW-Authenticate Elzevir)', async () => {
    const noAuth = await opdsFetch('/opds/', { user: null });
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get('www-authenticate')).toContain('Basic realm="Elzevir"');

    const badPass = await opdsFetch('/opds/', { user: ADMIN_USER, password: 'mauvais-mot-de-passe' });
    expect(badPass.status).toBe(401);
    expect(badPass.headers.get('www-authenticate')).toContain('Basic realm="Elzevir"');

    const unknownUser = await opdsFetch('/opds/', { user: 'utilisateur-inexistant', password: 'mauvais-mot-de-passe' });
    expect(unknownUser.status).toBe(401);
    expect(unknownUser.headers.get('www-authenticate')).toContain('Basic realm="Elzevir"');

    // Aucune distinction entre utilisateur inconnu et mauvais mot de passe
    expect(await badPass.json()).toEqual(await unknownUser.json());
  });

  it('2. renvoie des flux Atom bien formés, Content-Type exacts, redirection /opds -> /opds/ et opensearch.xml', async () => {
    const redir = await opdsFetch('/opds', { redirect: 'manual' });
    expect(redir.status).toBe(301);
    expect(redir.headers.get('location')).toBe('/opds/');

    const rootRes = await opdsFetch('/opds/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get('content-type')).toBe(OPDS_NAV_TYPE);
    expect(rootRes.headers.get('cache-control')).toBe('private, max-age=60');
    const rootFeed = parseFeed(await rootRes.text());
    expect(rootFeed.id).toBe('urn:elzevir:opds:root');
    expect(rootFeed.title).toBe('Elzevir');
    expect(rootFeed.updated).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const rootLinks = rootFeed.link ?? [];
    expect(rootLinks.find((l) => l['@_rel'] === 'self')?.['@_href']).toBe('/opds/');
    expect(rootLinks.find((l) => l['@_rel'] === 'start')?.['@_href']).toBe('/opds/');
    expect(rootLinks.find((l) => l['@_rel'] === 'search')?.['@_href']).toBe('/opds/opensearch.xml');
    expect(rootLinks.find((l) => l['@_rel'] === 'search')?.['@_type']).toBe(OPENSEARCH_TYPE);

    const navHrefs = (rootFeed.entry ?? []).map((e) => e.link?.[0]?.['@_href']);
    expect(navHrefs).toEqual(
      expect.arrayContaining([
        '/opds/recent',
        '/opds/series',
        '/opds/authors',
        '/opds/status/to_read',
        '/opds/status/reading',
        '/opds/status/read',
        '/opds/status/archived',
      ]),
    );

    const recentRes = await opdsFetch('/opds/recent');
    expect(recentRes.status).toBe(200);
    expect(recentRes.headers.get('content-type')).toBe(OPDS_ACQ_TYPE);
    expect(recentRes.headers.get('cache-control')).toBe('private, max-age=60');
    const recentFeed = parseFeed(await recentRes.text());
    expect(recentFeed.id).toBe('urn:elzevir:opds:recent');
    expect(recentFeed.title).toContain('Elzevir');
    expect(recentFeed.updated).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect((recentFeed.link ?? []).find((l) => l['@_rel'] === 'search')?.['@_href']).toBe('/opds/opensearch.xml');

    const osRes = await opdsFetch('/opds/opensearch.xml');
    expect(osRes.status).toBe(200);
    expect(osRes.headers.get('content-type')).toBe(OPENSEARCH_TYPE);
    const osXml = await osRes.text();
    expect(XMLValidator.validate(osXml)).toBe(true);
    const osDoc = xmlParser.parse(osXml) as ParsedOpenSearchDoc;
    expect(osDoc.OpenSearchDescription.ShortName).toBe('Elzevir');
    expect(osDoc.OpenSearchDescription.Url['@_type']).toBe('application/atom+xml');
    expect(osDoc.OpenSearchDescription.Url['@_template']).toBe('/opds/search?q={searchTerms}');
  });

  it('3. isole strictement les flux entre utilisateurs (owner_id)', async () => {
    const adminEpub = await buildEpub({
      title: 'Chronique Admin',
      creators: ['Alice Admin'],
      series: { name: 'Cycle Admin', index: 1 },
      chapterText: 'opds-iso-admin',
    });
    const memberEpub = await buildEpub({
      title: 'Chronique Membre',
      creators: ['Marc Membre'],
      series: { name: 'Cycle Membre', index: 1 },
      chapterText: 'opds-iso-member',
    });
    const adminBook = await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(context, adminEpub),
      originalName: 'admin.epub',
    });
    const memberBook = await ingestEpubSynced(context.epub, {
      ownerId: context.memberId,
      uploadPath: stageUpload(context, memberEpub),
      originalName: 'member.epub',
    });

    const memberRecent = parseFeed(await (await opdsFetch('/opds/recent', { user: MEMBER_USER, password: MEMBER_PASSWORD })).text());
    const memberIds = (memberRecent.entry ?? []).map((e) => e.id);
    expect(memberIds).toContain(`urn:elzevir:book:${memberBook.id}`);
    expect(memberIds).not.toContain(`urn:elzevir:book:${adminBook.id}`);

    const memberSeries = parseFeed(await (await opdsFetch('/opds/series', { user: MEMBER_USER, password: MEMBER_PASSWORD })).text());
    const seriesTitles = (memberSeries.entry ?? []).map((e) => e.title);
    expect(seriesTitles).toContain('Cycle Membre');
    expect(seriesTitles).not.toContain('Cycle Admin');

    const memberAuthors = parseFeed(await (await opdsFetch('/opds/authors', { user: MEMBER_USER, password: MEMBER_PASSWORD })).text());
    const authorTitles = (memberAuthors.entry ?? []).map((e) => e.title);
    expect(authorTitles).toContain('Membre, Marc');
    expect(authorTitles).not.toContain('Admin, Alice');

    // Accès direct à la série ou au livre/couverture d'un autre utilisateur → 404
    expect((await opdsFetch('/opds/series/cycle-admin', { user: MEMBER_USER, password: MEMBER_PASSWORD })).status).toBe(404);
    expect((await opdsFetch(`/opds/download/${adminBook.id}.epub`, { user: MEMBER_USER, password: MEMBER_PASSWORD })).status).toBe(404);
    expect((await opdsFetch(`/opds/cover/${adminBook.id}`, { user: MEMBER_USER, password: MEMBER_PASSWORD })).status).toBe(404);
  });

  it("4. masque les livres en corbeille dans tous les flux, le téléchargement et la couverture", async () => {
    const epub = await buildEpub({
      title: 'Livre Jetable',
      creators: ['Corinne Corbeille'],
      series: { name: 'Série Jetable', index: 1 },
      chapterText: 'opds-trash-book',
    });
    const book = await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(context, epub),
      originalName: 'jetable.epub',
    });

    expect(context.books.softDelete(context.adminId, book.id)).toBe(true);

    const recent = parseFeed(await (await opdsFetch('/opds/recent')).text());
    expect((recent.entry ?? []).map((e) => e.id)).not.toContain(`urn:elzevir:book:${book.id}`);

    const series = parseFeed(await (await opdsFetch('/opds/series')).text());
    expect((series.entry ?? []).map((e) => e.title)).not.toContain('Série Jetable');
    expect((await opdsFetch('/opds/series/serie-jetable')).status).toBe(404);

    const authors = parseFeed(await (await opdsFetch('/opds/authors')).text());
    expect((authors.entry ?? []).map((e) => e.title)).not.toContain('Corbeille, Corinne');

    const statusFeed = parseFeed(await (await opdsFetch('/opds/status/to_read')).text());
    expect((statusFeed.entry ?? []).map((e) => e.id)).not.toContain(`urn:elzevir:book:${book.id}`);

    const searchFeed = parseFeed(await (await opdsFetch('/opds/search?q=Jetable')).text());
    expect((searchFeed.entry ?? []).map((e) => e.id)).not.toContain(`urn:elzevir:book:${book.id}`);

    expect((await opdsFetch(`/opds/download/${book.id}.epub`)).status).toBe(404);
    expect((await opdsFetch(`/opds/cover/${book.id}`)).status).toBe(404);
  });

  it('5. télécharge un EPUB byte-identique (MD5 = file_hash_md5), supporte HEAD et sert les couvertures', async () => {
    const epub = await buildEpub({
      title: 'Octets Exacts',
      creators: ['Camille Hash'],
      language: 'fra',
      isbn: '978-0-306-40615-7',
      withCover: true,
      chapterText: 'opds-byte-identical-payload',
    });
    const book = await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(context, epub),
      originalName: 'octets.epub',
    });

    // Vérifier les métadonnées Atom de l'entrée (dc:*, cover, acquisition length)
    const recentFeed = parseFeed(await (await opdsFetch('/opds/recent')).text());
    const entry = (recentFeed.entry ?? []).find((e) => e.id === `urn:elzevir:book:${book.id}`);
    expect(entry).toBeDefined();
    expect(entry?.['dc:language']).toBe('fr');
    expect(entry?.['dc:publisher']).toBe('Pocket');
    expect(entry?.['dc:identifier']).toBe('urn:isbn:9780306406157');
    expect(entry?.['dc:issued']).toBe('2019-05-02');
    const acqLink = (entry?.link ?? []).find((l) => l['@_rel'] === 'http://opds-spec.org/acquisition');
    expect(acqLink).toMatchObject({
      '@_href': `/opds/download/${book.id}.epub`,
      '@_type': 'application/epub+zip',
      '@_length': String(book.file_size),
    });
    const imgLink = (entry?.link ?? []).find((l) => l['@_rel'] === 'http://opds-spec.org/image');
    const thumbLink = (entry?.link ?? []).find((l) => l['@_rel'] === 'http://opds-spec.org/image/thumbnail');
    expect(imgLink).toMatchObject({ '@_href': `/opds/cover/${book.id}`, '@_type': 'image/png' });
    expect(thumbLink).toMatchObject({ '@_href': `/opds/cover/${book.id}`, '@_type': 'image/png' });

    // GET téléchargement : corps byte-identique
    const dlRes = await opdsFetch(`/opds/download/${book.id}.epub`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-type')).toBe('application/epub+zip');
    expect(dlRes.headers.get('content-length')).toBe(String(book.file_size));
    expect(dlRes.headers.get('etag')).toBe(`"${book.file_hash_md5}"`);
    expect(dlRes.headers.get('last-modified')).toBeTruthy();
    expect(dlRes.headers.get('content-disposition')).toContain('attachment; filename="');
    expect(dlRes.headers.get('content-disposition')).toContain('.epub"');

    const body = Buffer.from(await dlRes.arrayBuffer());
    expect(body.length).toBe(book.file_size);
    expect(md5Buffer(body)).toBe(book.file_hash_md5);

    // HEAD téléchargement : mêmes en-têtes, corps vide
    const headRes = await opdsFetch(`/opds/download/${book.id}.epub`, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('application/epub+zip');
    expect(headRes.headers.get('content-length')).toBe(String(book.file_size));
    expect(headRes.headers.get('etag')).toBe(`"${book.file_hash_md5}"`);
    expect(headRes.headers.get('last-modified')).toBe(dlRes.headers.get('last-modified'));
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    // 404 pour un autre utilisateur
    const forbiddenDl = await opdsFetch(`/opds/download/${book.id}.epub`, { user: MEMBER_USER, password: MEMBER_PASSWORD });
    expect(forbiddenDl.status).toBe(404);

    // Couverture PNG + couverture JPEG + 404 si absente
    const coverRes = await opdsFetch(`/opds/cover/${book.id}`);
    expect(coverRes.status).toBe(200);
    expect(coverRes.headers.get('content-type')).toBe('image/png');
    expect(coverRes.headers.get('cache-control')).toBe('private, max-age=86400');
    expect((await coverRes.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const noCoverEpub = await buildEpub({ title: 'Sans Couverture', withCover: false, chapterText: 'opds-no-cover' });
    const noCoverBook = await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(context, noCoverEpub),
      originalName: 'nocover.epub',
    });
    expect((await opdsFetch(`/opds/cover/${noCoverBook.id}`)).status).toBe(404);

    // Couverture JPEG explicite
    const jpgName = `${noCoverBook.id}.jpg`;
    writeFileSync(path.join(context.config.coversDir, jpgName), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    context.books.setCover(context.adminId, noCoverBook.id, jpgName);
    const jpgRes = await opdsFetch(`/opds/cover/${noCoverBook.id}`);
    expect(jpgRes.status).toBe(200);
    expect(jpgRes.headers.get('content-type')).toBe('image/jpeg');
  });

  it('6. trie les séries par series_index, translittère les slugs, résout les collisions et gère auteurs + statuts', async () => {
    expect(slugify('Série Étrange')).toBe('serie-etrange');
    expect(slugify('  L’Œuvre — d’Été !! ')).toBe('l-oeuvre-d-ete');
    expect(slugify('a'.repeat(120)).length).toBeLessThanOrEqual(80);

    const t3 = await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(
        context,
        await buildEpub({
          title: 'Troisième Acte',
          creators: ['Élodie Auteure'],
          series: { name: 'Série Étrange', index: 3 },
          chapterText: 'opds-ser-3',
        }),
      ),
      originalName: 's3.epub',
    });
    const t1 = await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(
        context,
        await buildEpub({
          title: 'Premier Acte',
          creators: ['Élodie Auteure'],
          series: { name: 'Série Étrange', index: 1 },
          chapterText: 'opds-ser-1',
        }),
      ),
      originalName: 's1.epub',
    });
    const t2 = await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(
        context,
        await buildEpub({
          title: 'Deuxième Acte',
          creators: ['Élodie Auteure'],
          series: { name: 'Série Étrange', index: 2 },
          chapterText: 'opds-ser-2',
        }),
      ),
      originalName: 's2.epub',
    });

    // Deux séries produisant le même slug de base → suffixes uniques (-2)
    await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(
        context,
        await buildEpub({ title: 'Collision Un', series: { name: 'Alpha & Bêta', index: 1 }, chapterText: 'opds-col-1' }),
      ),
      originalName: 'c1.epub',
    });
    await ingestEpubSynced(context.epub, {
      ownerId: context.adminId,
      uploadPath: stageUpload(
        context,
        await buildEpub({ title: 'Collision Deux', series: { name: 'Alpha - Bêta', index: 1 }, chapterText: 'opds-col-2' }),
      ),
      originalName: 'c2.epub',
    });

    const seriesNav = parseFeed(await (await opdsFetch('/opds/series')).text());
    const strangeEntry = (seriesNav.entry ?? []).find((e) => e.title === 'Série Étrange');
    expect(strangeEntry?.link?.[0]?.['@_href']).toBe('/opds/series/serie-etrange');

    const colSlugs = (seriesNav.entry ?? [])
      .filter((e) => e.title === 'Alpha & Bêta' || e.title === 'Alpha - Bêta')
      .map((e) => e.link?.[0]?.['@_href'])
      .sort();
    expect(colSlugs).toEqual(['/opds/series/alpha-beta', '/opds/series/alpha-beta-2']);

    const seriesFeed = parseFeed(await (await opdsFetch('/opds/series/serie-etrange')).text());
    expect((seriesFeed.entry ?? []).map((e) => e.id)).toEqual([
      `urn:elzevir:book:${t1.id}`,
      `urn:elzevir:book:${t2.id}`,
      `urn:elzevir:book:${t3.id}`,
    ]);

    // Auteurs : trié par sort_title
    const authorsNav = parseFeed(await (await opdsFetch('/opds/authors')).text());
    const elodieEntry = (authorsNav.entry ?? []).find((e) => e.title === 'Auteure, Élodie');
    expect(elodieEntry?.link?.[0]?.['@_href']).toBe('/opds/authors/auteure-elodie');

    const authorFeed = parseFeed(await (await opdsFetch('/opds/authors/auteure-elodie')).text());
    expect((authorFeed.entry ?? []).map((e) => e.id)).toEqual([
      `urn:elzevir:book:${t2.id}`, // Deuxième Acte
      `urn:elzevir:book:${t1.id}`, // Premier Acte
      `urn:elzevir:book:${t3.id}`, // Troisième Acte
    ]);

    // Statuts valides et statut invalide → 400
    context.books.setStatus(context.adminId, t2.id, 'reading');
    const readingFeed = parseFeed(await (await opdsFetch('/opds/status/reading')).text());
    expect((readingFeed.entry ?? []).map((e) => e.id)).toContain(`urn:elzevir:book:${t2.id}`);
    expect((readingFeed.entry ?? []).map((e) => e.id)).not.toContain(`urn:elzevir:book:${t1.id}`);

    const badStatus = await opdsFetch('/opds/status/inconnu');
    expect(badStatus.status).toBe(400);
  });

  it('7. recherche (?q=), rejette q vide (400) et échappe les titres contenant <script>', async () => {
    expect((await opdsFetch('/opds/search')).status).toBe(400);
    expect((await opdsFetch('/opds/search?q=')).status).toBe(400);
    expect((await opdsFetch('/opds/search?q=%20%20')).status).toBe(400);

    const xssTitle = 'Guide <script>alert("xss")</script> & Sécurité';
    const xssBook = context.books.createWithHash(context.adminId, {
      title: xssTitle,
      sort_title: xssTitle,
      authors: [{ name: 'Jean <Test>', file_as: '<Test>, Jean' }],
      series: 'Série <XML> & Co',
      series_index: 1,
      language: 'fr',
      isbn: null,
      publisher: 'Éditions <A&B>',
      published_date: '2025-01-15',
      description: 'Texte avec <script> & "guillemets".',
      file_path: 'xss-book.epub',
      file_hash_md5: md5Buffer(Buffer.from('xss-book-unique')),
      file_size: 1234,
    });
    // Fixture créée hors ingestion : on la marque synchronisée pour qu'elle apparaisse en OPDS.
    context.books.setSyncEnabled(context.adminId, xssBook.id, true);

    // Recherche par titre
    const byTitleRes = await opdsFetch('/opds/search?q=script');
    expect(byTitleRes.status).toBe(200);
    const rawXml = await byTitleRes.text();
    expect(rawXml).not.toContain('<script>');
    expect(rawXml).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; Sécurité');
    const feed = parseFeed(rawXml);
    expect((feed.entry ?? []).map((e) => e.id)).toContain(`urn:elzevir:book:${xssBook.id}`);

    // Recherche par série
    const bySeriesRes = await opdsFetch('/opds/search?q=S%C3%A9rie%20%3CXML%3E');
    expect(bySeriesRes.status).toBe(200);
    const seriesFeed = parseFeed(await bySeriesRes.text());
    expect((seriesFeed.entry ?? []).map((e) => e.id)).toContain(`urn:elzevir:book:${xssBook.id}`);
  });

  it('8. exige HTTPS (403 sans X-Forwarded-Proto: https ni OPDS_ALLOW_HTTP=true) et respecte OPDS_ALLOW_HTTP', async () => {
    const plainHttp = await opdsFetch('/opds/', { https: false });
    expect(plainHttp.status).toBe(403);
    const errBody = (await plainHttp.json()) as { error: string };
    expect(errBody.error).toMatch(/HTTPS/i);

    // Même sans auth, HTTP non chiffré renvoie 403 (ne jamais inviter à envoyer le mot de passe en clair)
    const plainNoAuth = await opdsFetch('/opds/', { https: false, user: null });
    expect(plainNoAuth.status).toBe(403);

    // Avec OPDS_ALLOW_HTTP=true, HTTP local est accepté
    const localDev = await createTestContext({ TRUST_PROXY: '0', OPDS_ALLOW_HTTP: 'true' });
    try {
      const allowed = await fetch(`${localDev.baseUrl}/opds/`, {
        headers: { authorization: basicAuth(ADMIN_USER, ADMIN_PASSWORD) },
      });
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('content-type')).toBe(OPDS_NAV_TYPE);
    } finally {
      await localDev.close();
    }

    // Avec TRUST_PROXY=0 et OPDS_ALLOW_HTTP=false, X-Forwarded-Proto ne peut pas usurper HTTPS
    const noProxy = await createTestContext({ TRUST_PROXY: '0', OPDS_ALLOW_HTTP: 'false' });
    try {
      const spoofed = await fetch(`${noProxy.baseUrl}/opds/`, {
        headers: {
          'x-forwarded-proto': 'https',
          authorization: basicAuth(ADMIN_USER, ADMIN_PASSWORD),
        },
      });
      expect(spoofed.status).toBe(403);
    } finally {
      await noProxy.close();
    }
  });

  it('9. pagine à 50 entrées avec rel="next" (51 livres → 50 sur page 1, 1 sur page 2)', async () => {
    const paged = await createTestContext({ TRUST_PROXY: '1', OPDS_ALLOW_HTTP: 'false' });
    try {
      for (let i = 1; i <= 51; i += 1) {
        const label = `Volume ${String(i).padStart(2, '0')}`;
        paged.books.createWithHash(paged.adminId, {
          title: label,
          sort_title: label,
          authors: [{ name: 'Auteur Paginé', file_as: 'Paginé, Auteur' }],
          series: null,
          series_index: null,
          language: 'fr',
          isbn: null,
          publisher: null,
          published_date: null,
          description: null,
          file_path: `vol-${i}.epub`,
          file_hash_md5: md5Buffer(Buffer.from(`pagination-book-${i}`)),
          file_size: 1000 + i,
        });
      }
      // Fixtures créées hors ingestion : marquées synchronisées pour la pagination OPDS.
      paged.db.prepare('UPDATE library_entries SET sync_enabled = 1').run();

      const headers = {
        'x-forwarded-proto': 'https',
        authorization: basicAuth(ADMIN_USER, ADMIN_PASSWORD),
      };

      const page1Res = await fetch(`${paged.baseUrl}/opds/recent`, { headers });
      expect(page1Res.status).toBe(200);
      const page1 = parseFeed(await page1Res.text());
      expect(page1.entry?.length).toBe(50);
      const nextLink = (page1.link ?? []).find((l) => l['@_rel'] === 'next');
      expect(nextLink).toMatchObject({
        '@_href': '/opds/recent?page=2',
        '@_type': OPDS_ACQ_TYPE,
      });

      const page2Res = await fetch(`${paged.baseUrl}/opds/recent?page=2`, { headers });
      expect(page2Res.status).toBe(200);
      const page2 = parseFeed(await page2Res.text());
      expect(page2.entry?.length).toBe(1);
      expect((page2.link ?? []).find((l) => l['@_rel'] === 'next')).toBeUndefined();
      expect((page2.link ?? []).find((l) => l['@_rel'] === 'previous')?.['@_href']).toBe('/opds/recent');

      expect((await fetch(`${paged.baseUrl}/opds/recent?page=0`, { headers })).status).toBe(400);
      expect((await fetch(`${paged.baseUrl}/opds/recent?page=abc`, { headers })).status).toBe(400);
    } finally {
      await paged.close();
    }
  });
});
