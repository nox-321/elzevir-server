import { randomUUID } from 'node:crypto';
import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { editBook, type BookPatch } from '../epub/edit.js';
import { ingestBook } from '../epub/ingest.js';
import { normalizeIsbn, normalizeLanguage, splitAuthorName } from '../epub/normalize.js';
import type { EpubContext } from '../epub/types.js';
import { BOOK_FORMATS, FORMATS, formatFromName } from '../formats.js';
import { issueKey } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { allowLongReception } from '../lib/reception.js';
import { parseWith } from '../lib/validate.js';
import { MAX_TAGS, MAX_TAG_LENGTH, cleanTags } from '../library/tags.js';
import { BOOK_SORTS, BOOK_STATUSES, DEVICE_FILTERS, SHARE_FILTERS, type BookRecord, type BooksRepo } from '../repos/books.js';
import { MAX_DEVICE_TOKENS, type DeviceAccessRepo } from '../repos/device-access.js';
import type { InventoriesRepo } from '../repos/inventories.js';
import type { BookProgress, ProgressRepo } from '../repos/progress.js';
import type { ReviewsRepo } from '../repos/reviews.js';
import type { BookShelfRef, ShelvesRepo } from '../repos/shelves.js';

/**
 * Réception d'un EPUB ou d'un CBZ (champ `file`), écrit dans `tmpDir` au fil de l'eau. À placer après l'authentification :
 * l'envoi reçoit ici un délai plus long que les autres requêtes. Le format est vérifié ensuite, par `ingestBook`.
 */
export function createBookUpload(tmpDir: string): RequestHandler {
  const receive = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, callback) => callback(null, tmpDir),
      filename: (_req, _file, callback) => callback(null, randomUUID()),
    }),
    limits: { fileSize: FORMATS.cbz.maxBytes, files: 1, fields: 50, fieldSize: 64 * 1024 },
    // Les navigateurs écrivent le nom en UTF-8 ; il donne le titre d'un livre qui n'en a pas.
    defParamCharset: 'utf8',
    fileFilter: (_req, file, callback) => {
      if (formatFromName(file.originalname)) callback(null, true);
      else callback(new HttpError(415, /\.cbr$/i.test(file.originalname) ? 'upload.cbr' : 'upload.unsupported'));
    },
  }).single('file');
  return (req, res, next) => {
    allowLongReception(req);
    receive(req, res, next);
  };
}

const UNREADABLE_FORM = /^(Unexpected end of (form|file)|Malformed part header|Multipart: Boundary not found|Request (aborted|closed))$/;

/** Formulaire tronqué ou envoi interrompu : multer transmet l'erreur brute, sans code, qui deviendrait une erreur 500. */
export const refuseUnreadableForm: ErrorRequestHandler = (error: unknown, _req, _res, next) => {
  const unreadable = error instanceof Error && UNREADABLE_FORM.test(error.message);
  next(unreadable ? new HttpError(400, 'request.unreadable') : error);
};

/** Représentation publique d'un livre : ni `user_id`, ni `book_id`, ni chemin de fichier. */
export function toPublicBook(book: BookRecord, bookShelves?: BookShelfRef[]): Record<string, unknown> {
  return {
    id: book.id,
    title: book.title,
    sort_title: book.sort_title,
    authors: book.authors,
    series: book.series,
    series_index: book.series_index,
    language: book.language,
    isbn: book.isbn,
    publisher: book.publisher,
    published_date: book.published_date,
    description: book.description,
    tags: book.tags ?? [],
    file_hash_md5: book.file_hash_md5,
    file_size: book.file_size,
    format: book.format,
    reading_direction: book.reading_direction,
    details_in_file: book.details_in_file,
    has_cover: book.cover_path !== null,
    status: book.status,
    status_source: book.status_source,
    rating: book.rating,
    sync_enabled: book.sync_enabled,
    sent_at: book.sent_at,
    deleted_at: book.deleted_at,
    held: book.held,
    /** Par ce compte, avec tous ou avec des comptes choisis ; ceux-ci sont comptés par `shared_with`. */
    shared: book.held && (book.shared || book.chosen_shares > 0),
    shared_with: book.held && !book.shared ? book.chosen_shares : 0,
    shared_elsewhere: book.shared_elsewhere,
    can_edit: book.can_edit,
    can_share: book.can_share,
    can_delete: book.can_delete,
    added_at: book.added_at,
    updated_at: book.updated_at,
    ...(bookShelves !== undefined ? { shelves: bookShelves } : {}),
  };
}

/** Dernière progression connue ; `updated_at` est un epoch en secondes. */
export function toPublicProgress(found: BookProgress | undefined): BookProgress | null {
  return found ? { percentage: found.percentage, device: found.device, updated_at: found.updated_at } : null;
}

export function userId(req: Request): number {
  if (!req.user) throw new HttpError(401, 'auth.required');
  return req.user.id;
}

export function bookId(req: Request): number {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'book.notFound');
  return id;
}

const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((value) => (value === null || value === '' ? null : value));

const listSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(24),
  status: z.enum(BOOK_STATUSES).optional(),
  series: z.string().max(200).optional(),
  tag: z.string().max(MAX_TAG_LENGTH).optional(),
  shelf_id: z.coerce.number().int().min(1).optional(),
  q: z.string().max(200).optional(),
  share: z.enum(SHARE_FILTERS).optional(),
  device: z.enum(DEVICE_FILTERS).optional(),
  format: z.enum(BOOK_FORMATS).optional(),
  rating: z.union([z.literal('none'), z.coerce.number().int().min(1).max(5)]).optional(),
  sort: z.enum(BOOK_SORTS).optional(),
});

/** Étiquettes saisies, mises au propre. */
export const tagList = z.array(z.string().trim().min(1).max(MAX_TAG_LENGTH)).max(MAX_TAGS).transform(cleanTags);

const patchSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(500),
    authors: z
      .array(z.strictObject({ name: z.string().trim().min(1).max(200), file_as: z.string().trim().max(200).optional() }))
      .max(30),
    series: nullableText(200),
    series_index: z.number().min(0).max(100_000).nullable(),
    language: nullableText(35).refine((value) => value === null || normalizeLanguage(value) !== null, {
      message: issueKey('validation.language'),
    }),
    isbn: nullableText(40).refine((value) => value === null || normalizeIsbn(value) !== null, {
      message: issueKey('validation.isbn'),
    }),
    publisher: nullableText(200),
    published_date: nullableText(40).refine(
      (value) => value === null || /^\d{4}(-\d{2}(-\d{2}([T ][\d:.+\-Zz]+)?)?)?$/.test(value),
      { message: issueKey('validation.date') },
    ),
    description: nullableText(20_000),
    tags: tagList,
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: issueKey('validation.nothingToChange') });

const statusSchema = z.object({ status: z.enum(BOOK_STATUSES) });

const syncSchema = z.object({
  enabled: z.boolean(),
  /** Accès des liseuses visées (`GET /api/device-tokens`) ; absent, toutes. */
  devices: z.array(z.number().int().positive()).min(1).max(MAX_DEVICE_TOKENS).optional(),
  /** Rétablit un envoi annulé : ce n'est pas un nouveau choix à proposer la prochaine fois. */
  undo: z.boolean().optional(),
});

/** Longueur d'un avis, sur le site et sur la liseuse. */
export const MAX_REVIEW = 20_000;

const reviewSchema = z
  .strictObject({ rating: z.number().int().min(1).max(5).nullable(), review: nullableText(MAX_REVIEW) })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: issueKey('validation.nothingToChange') });

/** Avec tous les comptes ou avec personne, ou avec des comptes choisis. */
const shareSchema = z.union([z.strictObject({ shared: z.boolean() }), z.strictObject({ users: z.array(z.number().int().positive()).min(1).max(1_000) })]);

function toPatch(input: z.infer<typeof patchSchema>): BookPatch {
  const patch: BookPatch = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.authors !== undefined) {
    patch.authors = input.authors.map((author) => {
      const derived = splitAuthorName(author.name);
      return { name: author.name, file_as: author.file_as && author.file_as.length > 0 ? author.file_as : derived.file_as };
    });
  }
  if (input.series !== undefined) patch.series = input.series;
  if (input.series_index !== undefined) patch.series_index = input.series_index;
  if (input.language !== undefined) patch.language = input.language === null ? null : normalizeLanguage(input.language);
  if (input.isbn !== undefined) patch.isbn = input.isbn === null ? null : normalizeIsbn(input.isbn);
  if (input.publisher !== undefined) patch.publisher = input.publisher;
  if (input.published_date !== undefined) patch.published_date = input.published_date;
  if (input.description !== undefined) patch.description = input.description;
  if (input.tags !== undefined) patch.tags = input.tags;
  return patch;
}

export interface BooksRouterDeps {
  books: BooksRepo;
  shelves: ShelvesRepo;
  progress: ProgressRepo;
  inventories: InventoriesRepo;
  access: DeviceAccessRepo;
  reviews: ReviewsRepo;
  epub: EpubContext;
}

export function createBooksRouter({ books, shelves, progress, inventories, access, reviews, epub }: BooksRouterDeps): Router {
  const router = Router();

  const upload = createBookUpload(epub.tmpDir);

  /** Liseuses reconnues du compte, et dernier choix d'envoi : de quoi proposer la suite. */
  const sending = (owner: number) => ({
    send_devices: access.list(owner).map(({ id, name, model }) => ({ id, name, model })),
    send_choice: books.lastSendChoice(owner),
  });
  const targets = (owner: number, id: number) => ({ send_targets: books.mapSendTargets(owner, [id]).get(id) ?? [] });

  router.get('/', (req, res) => {
    const owner = userId(req);
    const query = Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== ''));
    const filters = parseWith(listSchema, query);
    const page = books.list(owner, {
      page: filters.page,
      perPage: filters.perPage,
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.series ? { series: filters.series } : {}),
      ...(filters.tag ? { tag: filters.tag } : {}),
      ...(filters.shelf_id !== undefined ? { shelfId: filters.shelf_id } : {}),
      ...(filters.q ? { q: filters.q } : {}),
      ...(filters.share ? { share: filters.share } : {}),
      ...(filters.device ? { device: filters.device } : {}),
      ...(filters.format ? { format: filters.format } : {}),
      ...(filters.rating !== undefined ? { rating: filters.rating } : {}),
      ...(filters.sort ? { sort: filters.sort } : {}),
    });
    const ids = page.items.map((book) => book.id);
    const shelvesMap = shelves.mapShelvesByBookIds(owner, ids);
    const progressMap = progress.mapByBookIds(owner, ids);
    const present = books.listPresent(owner, ids);
    const targetsMap = books.mapSendTargets(owner, ids);
    res.json({
      items: page.items.map((book) => ({
        ...toPublicBook(book, shelvesMap.get(book.id) ?? []),
        progress: toPublicProgress(progressMap.get(book.id)),
        on_device: present.has(book.id),
        send_targets: targetsMap.get(book.id) ?? [],
      })),
      total: page.total,
      page: page.page,
      perPage: page.perPage,
      has_books: books.hasAny(owner),
      has_device: inventories.knowsDevice(owner),
      ...sending(owner),
    });
  });

  router.post('/', upload, async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, 'upload.missing');
    const owner = userId(req);
    const created = await ingestBook(epub, { ownerId: owner, uploadPath: file.path, originalName: file.originalname });
    // La liseuse a pu envoyer une progression pour ce fichier avant qu'il soit ajouté.
    progress.alignStatuses(owner, [created.id]);
    res.status(201).json({
      ...toPublicBook(books.findById(owner, created.id) ?? created, []),
      probable_duplicate: books.findProbableDuplicate(owner, created.id),
    });
  });

  router.get('/tags', (req, res) => {
    res.json(books.listTags(userId(req)));
  });

  router.get('/:id', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const book = books.findById(owner, id);
    if (!book) throw new HttpError(404, 'book.notFound');
    const bookShelves = shelves.mapShelvesByBookIds(owner, [id]).get(id) ?? [];
    res.json({
      ...toPublicBook(book, bookShelves),
      review: reviews.find(owner, id)?.review ?? null,
      hashes: books.listHashes(owner, id),
      probable_duplicate: books.findProbableDuplicate(owner, id),
      progress: toPublicProgress(progress.latestForBook(owner, id)),
      on_device: books.listPresent(owner, [id]).has(id),
      ...targets(owner, id),
      devices: inventories.mapByBookIds(owner, [id]).get(id) ?? [],
      has_device: inventories.knowsDevice(owner),
      ...sending(owner),
    });
  });

  router.patch('/:id', async (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const patch = toPatch(parseWith(patchSchema, req.body));
    const updated = await editBook(epub, owner, id, patch);
    const bookShelves = shelves.mapShelvesByBookIds(owner, [id]).get(id) ?? [];
    res.json(toPublicBook(updated, bookShelves));
  });

  router.delete('/:id', (req, res) => {
    books.softDelete(userId(req), bookId(req));
    res.status(204).end();
  });

  router.post('/:id/restore', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const restored = books.restore(owner, id);
    if (!restored) throw new HttpError(404, 'book.notFoundInTrash');
    const bookShelves = shelves.mapShelvesByBookIds(owner, [id]).get(id) ?? [];
    res.json(toPublicBook(restored, bookShelves));
  });

  router.patch('/:id/status', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const { status } = parseWith(statusSchema, req.body);
    const updated = books.setStatus(owner, id, status);
    if (!updated) throw new HttpError(404, 'book.notFound');
    const bookShelves = shelves.mapShelvesByBookIds(owner, [id]).get(id) ?? [];
    res.json(toPublicBook(updated, bookShelves));
  });

  router.patch('/:id/sync', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const { enabled, devices = null, undo } = parseWith(syncSchema, req.body);
    if (!books.setSyncEnabled(owner, id, enabled, devices)) throw new HttpError(404, 'book.notFound');
    if (enabled && !undo) books.saveSendChoice(owner, devices);
    const updated = books.findById(owner, id);
    if (!updated) throw new HttpError(404, 'book.notFound');
    const bookShelves = shelves.mapShelvesByBookIds(owner, [id]).get(id) ?? [];
    res.json({ ...toPublicBook(updated, bookShelves), ...targets(owner, id) });
  });

  router.get('/:id/share', (req, res) => {
    const share = books.shareOf(userId(req), bookId(req));
    res.json(share === 'all' ? { shared: true, users: [] } : { shared: share.length > 0, users: share });
  });

  router.patch('/:id/share', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    const share = parseWith(shareSchema, req.body);
    const updated = books.setShare(owner, id, 'users' in share ? share.users : share.shared ? 'all' : []);
    res.json(toPublicBook(updated, shelves.mapShelvesByBookIds(owner, [id]).get(id) ?? []));
  });

  /** Note et avis, privés : ouverts à qui voit le livre, même sans droit sur sa fiche. */
  router.put('/:id/review', (req, res) => {
    const owner = userId(req);
    const id = bookId(req);
    if (!reviews.save(owner, id, parseWith(reviewSchema, req.body), Math.floor(Date.now() / 1000))) throw new HttpError(404, 'book.notFound');
    res.json(reviews.find(owner, id));
  });

  router.get('/:id/cover', (req, res, next) => {
    const book = books.findById(userId(req), bookId(req));
    if (!book?.cover_path) throw new HttpError(404, 'book.coverNotFound');
    res.sendFile(book.cover_path, { root: epub.coversDir, headers: { 'Cache-Control': 'private, max-age=3600' } }, (error) => {
      if (error) next(error);
    });
  });

  return router;
}
