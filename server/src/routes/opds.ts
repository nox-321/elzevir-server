import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { basicUsername, createBasicAuth } from '../auth/basic.js';
import type { AttemptLimiter } from '../auth/bruteforce.js';
import { comicHeaders, completesFile, openComic, requestedPart, type Part } from '../cbz/stream.js';
import type { Config } from '../config.js';
import { openEpub } from '../epub/stream.js';
import { FORMATS } from '../formats.js';
import type { LanguageCode } from '../i18n/languages.js';
import { accountLanguage } from '../i18n/request.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { requireHttps } from '../lib/https.js';
import { createRequestLog } from '../opds/request-log.js';
import { OpdsSlugCache } from '../opds/slug-cache.js';
import {
  OPDS_ACQ_TYPE,
  OPDS_NAV_TYPE,
  OPENSEARCH_TYPE,
  coverMimeType,
  renderAcquisitionFeed,
  renderNavigationFeed,
  renderOpenSearchXml,
  toAtomDate,
  toHttpDate,
  type NavigationEntry,
} from '../opds/xml.js';
import { BOOK_STATUSES, type BookPage, type BookRecord, type BookStatus, type BooksRepo } from '../repos/books.js';
import type { DeviceAccessRepo } from '../repos/device-access.js';
import type { DeviceView } from '../repos/sends.js';
import type { UsersRepo } from '../repos/users.js';

export const OPDS_PAGE_SIZE = 50;

export interface OpdsRouterDeps {
  config: Config;
  users: UsersRepo;
  access: DeviceAccessRepo;
  books: BooksRepo;
  limiter: AttemptLimiter;
}

/** Seul KOReader fait foi : un téléchargement depuis un navigateur ne signifie pas que la liseuse a le livre. */
function isKoreader(req: Request): boolean {
  return (req.get('user-agent') ?? '').startsWith('KOReader/');
}

function ownerId(req: Request): number {
  if (!req.user) throw new HttpError(401, 'auth.required');
  return req.user.id;
}

/** Le catalogue ne montre à une liseuse que ce qu'elle doit recevoir. */
function deviceView(req: Request): DeviceView {
  return req.deviceTokenId ?? null;
}

function parsePage(raw: unknown): number {
  if (raw === undefined || raw === '') return 1;
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
    throw new HttpError(400, 'opds.invalidPage');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new HttpError(400, 'opds.pageTooLarge');
  }
  return value;
}

function paramString(req: Request, name: string): string | undefined {
  const value = req.params[name];
  return typeof value === 'string' ? value : undefined;
}

function parsePositiveId(raw: string | undefined): number | null {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

function buildPageHref(basePath: string, page: number, extraParams?: Record<string, string>): string {
  const params = new URLSearchParams();
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) params.set(key, value);
  }
  if (page > 1) params.set('page', String(page));
  const query = params.toString();
  return query ? `${basePath}?${query}` : basePath;
}

function latestUpdatedFromPage(page: BookPage): string {
  let latest: string | null = null;
  for (const book of page.items) {
    if (latest === null || book.updated_at > latest) latest = book.updated_at;
  }
  return toAtomDate(latest);
}

function sendXml(req: Request, res: Response, contentType: string, xml: string, cacheControl = 'private, max-age=60'): void {
  const payload = Buffer.from(xml, 'utf8');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Content-Length', String(payload.length));
  res.status(200);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(payload);
}

function sendAcquisitionPage(
  books: BooksRepo,
  req: Request,
  res: Response,
  options: { id: string; title: string; basePath: string; page: BookPage; extraParams?: Record<string, string> },
): void {
  const { page, basePath, extraParams } = options;
  res.locals['opdsEntries'] = page.items.length;
  const selfHref = buildPageHref(basePath, page.page, extraParams);
  const nextHref = page.page * page.perPage < page.total ? buildPageHref(basePath, page.page + 1, extraParams) : undefined;
  const prevHref = page.page > 1 ? buildPageHref(basePath, page.page - 1, extraParams) : undefined;
  const xml = renderAcquisitionFeed({
    id: options.id,
    title: options.title,
    updated: latestUpdatedFromPage(page),
    selfHref,
    ...(nextHref ? { nextHref } : {}),
    ...(prevHref ? { prevHref } : {}),
    books: page.items,
    ...(isKoreader(req) && { sends: books.mapQueuedAt(ownerId(req), page.items.map(({ id }) => id), deviceView(req)) }),
  });
  sendXml(req, res, OPDS_ACQ_TYPE, xml);
}

function resolveInside(rootDir: string, relativePath: string): string | null {
  const resolvedRoot = path.resolve(rootDir);
  const resolved = path.resolve(resolvedRoot, relativePath);
  if (!resolved.startsWith(`${resolvedRoot}${path.sep}`)) return null;
  return resolved;
}

function safeAttachmentFilename(filePath: string): string {
  return path.basename(filePath).replace(/["\\\r\n]/g, '_');
}

function isBookStatus(value: string): value is BookStatus {
  return (BOOK_STATUSES as readonly string[]).includes(value);
}

function streamFile(req: Request, res: Response, next: NextFunction, filePath: string): void {
  if (req.method === 'HEAD') res.status(200).end();
  else send(res, next, createReadStream(filePath));
}

function send(res: Response, next: NextFunction, stream: Readable, status = 200): void {
  stream.on('error', (error) => {
    if (!res.headersSent) next(error);
    else res.destroy(error);
  });
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  res.status(status);
  stream.pipe(res);
}

export function createOpdsRouter({ config, users, access, books, limiter }: OpdsRouterDeps): Router {
  const router = Router();
  const slugCache = new OpdsSlugCache(books);
  const feedLanguage = (req: Request): LanguageCode => accountLanguage(req, config.defaultLanguage);

  // Journalisation d'abord : on veut voir aussi les refus 403 (HTTP) et 401 (identifiants).
  router.use(createRequestLog((req) => basicUsername(req.get('authorization'))));
  router.use(requireHttps(config, 'opds.httpsRequired'));
  router.use(createBasicAuth(users, access, limiter));

  router.get('/', (req, res) => {
    const pathname = req.originalUrl.split('?')[0];
    if (pathname === '/opds') {
      res.redirect(301, '/opds/');
      return;
    }
    const owner = ownerId(req);
    const language = feedLanguage(req);
    const stats = books.opdsStats(owner, { forDevice: deviceView(req) });
    const seriesList = slugCache.listSeries(owner, deviceView(req));
    const authorsList = slugCache.listAuthors(owner, deviceView(req));
    const updated = toAtomDate(stats.latestUpdated);

    const entries: NavigationEntry[] = [
      {
        id: 'urn:elzevir:opds:recent',
        title: msg('opds.recent')(language),
        updated,
        content: msg('opds.bookCount', { count: stats.total })(language),
        href: '/opds/recent',
        kind: 'acquisition',
      },
      {
        id: 'urn:elzevir:opds:series',
        title: msg('opds.series')(language),
        updated,
        content: msg('opds.seriesCount', { count: seriesList.length })(language),
        href: '/opds/series',
        kind: 'navigation',
      },
      {
        id: 'urn:elzevir:opds:authors',
        title: msg('opds.authors')(language),
        updated,
        content: msg('opds.authorCount', { count: authorsList.length })(language),
        href: '/opds/authors',
        kind: 'navigation',
      },
      ...BOOK_STATUSES.map((status): NavigationEntry => ({
        id: `urn:elzevir:opds:status:${status}`,
        title: msg(`opds.status.${status}`)(language),
        updated,
        content: msg('opds.bookCount', { count: stats.byStatus[status] })(language),
        href: `/opds/status/${status}`,
        kind: 'acquisition',
      })),
    ];

    const xml = renderNavigationFeed({
      id: 'urn:elzevir:opds:root',
      title: 'Elzevir',
      updated,
      selfHref: '/opds/',
      entries,
    });
    sendXml(req, res, OPDS_NAV_TYPE, xml);
  });

  router.get('/opensearch.xml', (req, res) => {
    sendXml(req, res, OPENSEARCH_TYPE, renderOpenSearchXml(msg('opds.searchDescription')(feedLanguage(req))), 'private, max-age=3600');
  });

  router.get('/recent', (req, res) => {
    const owner = ownerId(req);
    const language = feedLanguage(req);
    const pageNum = parsePage(req.query['page']);
    const page = books.list(owner, { page: pageNum, perPage: OPDS_PAGE_SIZE, forDevice: deviceView(req) });
    sendAcquisitionPage(books, req, res, {
      id: 'urn:elzevir:opds:recent',
      title: msg('opds.feedTitle', { name: msg('opds.recent') })(language),
      basePath: '/opds/recent',
      page,
    });
  });

  router.get('/series', (req, res) => {
    const owner = ownerId(req);
    const language = feedLanguage(req);
    const seriesList = slugCache.listSeries(owner, deviceView(req));
    let latest: string | null = null;
    const entries: NavigationEntry[] = seriesList.map(({ slug, item }) => {
      if (latest === null || item.updated_at > latest) latest = item.updated_at;
      return {
        id: `urn:elzevir:opds:series:${slug}`,
        title: item.series,
        updated: toAtomDate(item.updated_at),
        content: msg('opds.volumeCount', { count: item.count })(language),
        href: `/opds/series/${slug}`,
        kind: 'acquisition',
      };
    });
    const xml = renderNavigationFeed({
      id: 'urn:elzevir:opds:series',
      title: msg('opds.feedTitle', { name: msg('opds.series') })(language),
      updated: toAtomDate(latest),
      selfHref: '/opds/series',
      entries,
    });
    sendXml(req, res, OPDS_NAV_TYPE, xml);
  });

  router.get('/series/:slug', (req, res) => {
    const owner = ownerId(req);
    const language = feedLanguage(req);
    const slug = req.params['slug'] ?? '';
    const resolved = slugCache.resolveSeries(owner, deviceView(req), slug);
    if (!resolved) throw new HttpError(404, 'opds.seriesNotFound');
    const pageNum = parsePage(req.query['page']);
    const page = books.listBySeries(owner, resolved.series, pageNum, OPDS_PAGE_SIZE, { forDevice: deviceView(req) });
    sendAcquisitionPage(books, req, res, {
      id: `urn:elzevir:opds:series:${slug}`,
      title: msg('opds.feedTitle', { name: resolved.series })(language),
      basePath: `/opds/series/${slug}`,
      page,
    });
  });

  router.get('/authors', (req, res) => {
    const owner = ownerId(req);
    const language = feedLanguage(req);
    const authorsList = slugCache.listAuthors(owner, deviceView(req));
    let latest: string | null = null;
    const entries: NavigationEntry[] = authorsList.map(({ slug, item }) => {
      if (latest === null || item.updated_at > latest) latest = item.updated_at;
      return {
        id: `urn:elzevir:opds:authors:${slug}`,
        title: item.file_as,
        updated: toAtomDate(item.updated_at),
        content: msg('opds.bookCount', { count: item.count })(language),
        href: `/opds/authors/${slug}`,
        kind: 'acquisition',
      };
    });
    const xml = renderNavigationFeed({
      id: 'urn:elzevir:opds:authors',
      title: msg('opds.feedTitle', { name: msg('opds.authors') })(language),
      updated: toAtomDate(latest),
      selfHref: '/opds/authors',
      entries,
    });
    sendXml(req, res, OPDS_NAV_TYPE, xml);
  });

  router.get('/authors/:slug', (req, res) => {
    const owner = ownerId(req);
    const language = feedLanguage(req);
    const slug = req.params['slug'] ?? '';
    const resolved = slugCache.resolveAuthor(owner, deviceView(req), slug);
    if (!resolved) throw new HttpError(404, 'opds.authorNotFound');
    const pageNum = parsePage(req.query['page']);
    const page = books.listByAuthor(owner, resolved.file_as, pageNum, OPDS_PAGE_SIZE, { forDevice: deviceView(req) });
    sendAcquisitionPage(books, req, res, {
      id: `urn:elzevir:opds:authors:${slug}`,
      title: msg('opds.feedTitle', { name: resolved.file_as })(language),
      basePath: `/opds/authors/${slug}`,
      page,
    });
  });

  router.get('/status/:status', (req, res) => {
    const owner = ownerId(req);
    const language = feedLanguage(req);
    const status = req.params['status'] ?? '';
    if (!isBookStatus(status)) {
      throw new HttpError(400, msg('opds.invalidStatus', { values: BOOK_STATUSES.join(', ') }));
    }
    const pageNum = parsePage(req.query['page']);
    const page = books.list(owner, { status, page: pageNum, perPage: OPDS_PAGE_SIZE, forDevice: deviceView(req) });
    sendAcquisitionPage(books, req, res, {
      id: `urn:elzevir:opds:status:${status}`,
      title: msg('opds.feedTitle', { name: msg(`opds.status.${status}`) })(language),
      basePath: `/opds/status/${status}`,
      page,
    });
  });

  router.get('/search', (req, res) => {
    const owner = ownerId(req);
    const language = feedLanguage(req);
    const rawQuery = req.query['q'];
    if (typeof rawQuery !== 'string' || rawQuery.trim().length === 0) {
      throw new HttpError(400, 'opds.queryRequired');
    }
    const query = rawQuery.trim();
    const pageNum = parsePage(req.query['page']);
    const page = books.searchOpds(owner, query, pageNum, OPDS_PAGE_SIZE, { forDevice: deviceView(req) });
    sendAcquisitionPage(books, req, res, {
      id: `urn:elzevir:opds:search:${encodeURIComponent(query)}`,
      title: msg('opds.searchTitle', { query })(language),
      basePath: '/opds/search',
      page,
      extraParams: { q: query },
    });
  });

  const handleDownload: RequestHandler = async (req, res, next) => {
    const match = /^([1-9]\d*)\.([a-z]+)$/.exec(paramString(req, 'file') ?? '');
    const id = parsePositiveId(match?.[1]);
    if (id === null) throw new HttpError(404, 'book.notFound');
    const owner = ownerId(req);
    const findBook = (): BookRecord => {
      const found = books.findById(owner, id, { forDevice: deviceView(req) });
      if (!found || match?.[2] !== found.format) throw new HttpError(404, 'book.notFound');
      return found;
    };
    let book = findBook();

    const filePath = resolveInside(config.booksDir, book.file_path);
    if (!filePath) throw new HttpError(404, 'book.fileNotFound');

    let fileStat;
    try {
      fileStat = await stat(filePath);
    } catch {
      throw new HttpError(404, 'book.fileNotFound');
    }
    if (!fileStat.isFile()) throw new HttpError(404, 'book.fileNotFound');

    let content: Readable | undefined;
    let part: Part | null = null;
    if (req.method === 'GET') {
      if (book.format === 'cbz') ({ book, part, stream: content } = await openComic(books, config.booksDir, findBook, (current) => requestedPart(req, res, current)));
      else ({ book, stream: content } = await openEpub(config.booksDir, findBook));
      // Client parti pendant l'attente d'une écriture : rien ne lirait ce flux, ni ne le fermerait.
      if (res.destroyed) {
        content.destroy();
        return;
      }
    }
    const { file_hash_md5: hash } = book;

    res.setHeader('Content-Type', FORMATS[book.format].mime);
    res.setHeader('Content-Length', String(book.file_size));
    res.setHeader('ETag', `"${book.file_hash_md5}"`);
    if (book.format === 'cbz') res.set(comicHeaders(book, part));
    res.setHeader('Last-Modified', toHttpDate(book.updated_at));
    res.setHeader('Content-Disposition', `attachment; filename="${safeAttachmentFilename(book.file_path)}"`);
    res.setHeader('Cache-Control', 'private, must-revalidate');
    if (req.method === 'GET') {
      // `finish` signifie « toute la réponse est remise au système », pas « reçue » : une coupure à la fin d'un petit fichier
      // passe inaperçue. Le module Elzevir annonce donc qu'il confirmera (`/device/received`) : le livre reste marqué d'ici là.
      const willConfirm = req.get('x-elzevir-ack') === '1';
      res.on('finish', () => {
        if ((res.statusCode !== 200 && res.statusCode !== 206) || !completesFile(req, book, part)) return;
        try {
          books.markReceived(owner, hash);
          if (isKoreader(req) && !willConfirm) books.markSent(owner, id, deviceView(req));
        } catch (error) {
          console.error(`[opds] Livre #${id} envoyé, mais non marqué comme tel :`, error);
        }
      });
    }
    if (content) send(res, next, content, part ? 206 : 200);
    else res.status(200).end();
  };

  router.route('/download/:file').get(handleDownload).head(handleDownload);

  const handleCover: RequestHandler = async (req, res, next) => {
    const id = parsePositiveId(paramString(req, 'id'));
    if (id === null) throw new HttpError(404, 'book.coverNotFound');
    const book = books.findById(ownerId(req), id, { forDevice: deviceView(req) });
    if (!book?.cover_path) throw new HttpError(404, 'book.coverNotFound');

    const coverPath = resolveInside(config.coversDir, book.cover_path);
    if (!coverPath) throw new HttpError(404, 'book.coverNotFound');

    let fileStat;
    try {
      fileStat = await stat(coverPath);
    } catch {
      throw new HttpError(404, 'book.coverNotFound');
    }
    if (!fileStat.isFile()) throw new HttpError(404, 'book.coverNotFound');

    res.setHeader('Content-Type', coverMimeType(book.cover_path));
    res.setHeader('Content-Length', String(fileStat.size));
    res.setHeader('Cache-Control', 'private, max-age=86400');
    streamFile(req, res, next, coverPath);
  };

  router.route('/cover/:id').get(handleCover).head(handleCover);

  router.use((_req, _res) => {
    throw new HttpError(404, 'opds.feedNotFound');
  });

  return router;
}
