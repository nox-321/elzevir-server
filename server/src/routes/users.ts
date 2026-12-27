import { Router, type Request } from 'express';
import { z } from 'zod';
import { randomSyncKeyMd5 } from '../auth/kosync.js';
import { generateTemporaryPassword, hashPassword } from '../auth/password.js';
import { issueKey } from '../i18n/text.js';
import { removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { FontsRepo } from '../repos/fonts.js';
import type { ProgressRepo } from '../repos/progress.js';
import { BOOK_DISPOSALS, type UsersRepo } from '../repos/users.js';
import { fontPath } from '../fonts/files.js';
import { removeBookFiles } from '../trash.js';
import { userId } from './books.js';

const roleSchema = z.enum(['admin', 'member']);
/** Ni « : » (séparateur de l'authentification Basic), ni accent (que certaines liseuses encodent mal). */
const createSchema = z.strictObject({
  username: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._@-]{1,40}$/, { message: issueKey('validation.username') }),
  role: roleSchema.default('member'),
});
const updateSchema = z.strictObject({ role: roleSchema });
/** Sans précision, les livres sont repris : rien n'est effacé par oubli. */
const deleteSchema = z.strictObject({ books: z.enum(BOOK_DISPOSALS).default('transfer') });

export interface UsersRouterDeps {
  users: UsersRepo;
  progress: ProgressRepo;
  fonts: FontsRepo;
  booksDir: string;
  coversDir: string;
  fontsDir: string;
}

function accountId(req: Request): number {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'account.notFound');
  return id;
}

function log(message: string): void {
  process.stdout.write(`[comptes] ${message}\n`);
}

/** Gestion des comptes, à monter derrière `requireAdmin`. Un mot de passe temporaire n'est renvoyé qu'ici, une seule fois. */
export function createUsersRouter({ users, progress, fonts, booksDir, coversDir, fontsDir }: UsersRouterDeps): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/', (_req, res) => {
    res.json(users.listAccounts());
  });

  router.post('/', async (req, res) => {
    const { username, role } = parseWith(createSchema, req.body);
    const password = generateTemporaryPassword();
    const account = users.createAccount(userId(req), {
      username,
      passwordHash: await hashPassword(password),
      syncKeyMd5: randomSyncKeyMd5(),
      role,
    });
    log(`« ${account.username} » (${account.role}) créé par « ${req.user?.username} ».`);
    res.status(201).json({ ...account, temporary_password: password });
  });

  router.patch('/:id', (req, res) => {
    const { role } = parseWith(updateSchema, req.body);
    const account = users.setRole(userId(req), accountId(req), role);
    log(`« ${account.username} » passé « ${account.role} » par « ${req.user?.username} ».`);
    res.json(account);
  });

  router.post('/:id/reset-password', async (req, res) => {
    const password = generateTemporaryPassword();
    const account = users.resetPassword(userId(req), accountId(req), await hashPassword(password));
    log(`Mot de passe de « ${account.username} » réinitialisé par « ${req.user?.username} ».`);
    res.json({ ...account, temporary_password: password });
  });

  router.delete('/:id', async (req, res) => {
    const { books } = parseWith(deleteSchema, req.query);
    const admin = userId(req);
    const id = accountId(req);
    const orphanFonts = fonts.list(id);
    const deleted = users.deleteAccount(admin, id, books);
    removeBookFiles({ booksDir, coversDir }, deleted.orphans);
    progress.alignStatuses(admin, deleted.transferredIds);
    for (const font of orphanFonts) await removeQuiet(fontPath(fontsDir, font));
    log(
      `« ${deleted.username} » supprimé par « ${req.user?.username} » : ` +
        `${deleted.transferredIds.length} livre(s) repris, ${deleted.orphans.length} effacé(s).`,
    );
    res.status(204).end();
  });

  return router;
}
