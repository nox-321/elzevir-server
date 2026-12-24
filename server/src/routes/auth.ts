import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { AttemptLimiter, assertNotBlocked, clientKey } from '../auth/bruteforce.js';
import { hashPassword, findPasswordWeakness, verifyAgainstDummy, verifyPassword } from '../auth/password.js';
import type { SessionService } from '../auth/session.js';
import { md5String } from '../epub/hash.js';
import { LANGUAGE_CODES, parseLanguageChoice } from '../i18n/languages.js';
import { issueKey } from '../i18n/text.js';
import { DATE_FORMATS, TIME_FORMATS } from '../lib/date-formats.js';
import { HttpError } from '../lib/errors.js';
import { parseWith } from '../lib/validate.js';
import type { LibraryMode } from '../repos/library.js';
import type { UserRecord, UsersRepo } from '../repos/users.js';

const loginSchema = z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(1000) });
const passwordSchema = z.object({ current: z.string().min(1).max(1000), next: z.string().min(1).max(1000) });
const accountSchema = z
  .strictObject({
    language: z.enum(['auto', ...LANGUAGE_CODES]),
    date_format: z.enum(DATE_FORMATS),
    time_format: z.enum(TIME_FORMATS),
    auto_next_volume: z.boolean(),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: issueKey('validation.nothingToChange') });
const syncKeySchema = z.object({ password: z.string().min(1).max(1000) });

export interface AuthRouterDeps {
  users: UsersRepo;
  sessions: SessionService;
  limiter: AttemptLimiter;
  libraryMode: LibraryMode;
}

/** Masque une clé de sync : 8 premiers caractères suivis de « … ». */
export function maskSyncKey(key: string): string {
  return `${key.slice(0, 8)}…`;
}

/** Compte tel que le front le connaît, avec le mode de bibliothèque du serveur. */
function toPublicUser(user: UserRecord, libraryMode: LibraryMode): Record<string, unknown> {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    language: parseLanguageChoice(user.language),
    date_format: user.date_format,
    time_format: user.time_format,
    auto_next_volume: user.auto_next_volume === 1,
    must_change_password: user.must_change_password === 1,
    library_mode: libraryMode,
  };
}

export function createAuthRouter({ users, sessions, limiter, libraryMode }: AuthRouterDeps): Router {
  /** Le compte est relu après le calcul : il a pu être supprimé, ou son mot de passe réinitialisé, entre-temps. */
  async function checkPassword(user: UserRecord, password: string): Promise<boolean> {
    return (await verifyPassword(user.password_hash, password)) && users.findById(user.id)?.password_hash === user.password_hash;
  }

  const router = Router();
  const requireSession = sessions.requireSession();
  /** Seules routes ouvertes à un compte dont le mot de passe est encore temporaire. */
  const requireAnySession = sessions.requireSession({ allowTemporaryPassword: true });

  router.post('/login', async (req, res) => {
    assertNotBlocked(limiter, req);
    const { username, password } = parseWith(loginSchema, req.body);
    const user = users.findByUsername(username);
    const valid = user ? await checkPassword(user, password) : (await verifyAgainstDummy(password), false);
    if (!user || !valid) {
      limiter.recordFailure(clientKey(req));
      throw new HttpError(401, 'auth.badCredentials');
    }
    sessions.setCookie(req, res, sessions.create(user.id));
    res.json(toPublicUser(user, libraryMode));
  });

  router.post('/logout', requireAnySession, (req, res) => {
    if (req.sessionId) sessions.destroy(req.sessionId);
    sessions.clearCookie(req, res);
    res.status(204).end();
  });

  router.get('/me', requireAnySession, (req, res) => {
    const current = req.user ? users.findById(req.user.id) : undefined;
    if (!current) throw new HttpError(401, 'auth.required');
    res.json({ ...toPublicUser(current, libraryMode), sync_key_md5: maskSyncKey(current.sync_key_md5) });
  });

  /** Réglages du compte connecté, et de lui seul ; seuls ceux qui sont envoyés changent. */
  router.patch('/me', requireSession, (req, res) => {
    const settings = parseWith(accountSchema, req.body);
    if (!req.user) throw new HttpError(401, 'auth.required');
    users.updateSettings(req.user.id, settings);
    res.json(settings);
  });

  router.post('/password', requireAnySession, async (req, res) => {
    assertNotBlocked(limiter, req);
    const { current: currentPassword, next: nextPassword } = parseWith(passwordSchema, req.body);
    const user = req.user ? users.findById(req.user.id) : undefined;
    if (!user || !req.sessionId) throw new HttpError(401, 'auth.required');
    if (!(await checkPassword(user, currentPassword))) {
      limiter.recordFailure(clientKey(req));
      throw new HttpError(403, 'auth.wrongCurrentPassword');
    }
    const weakness = findPasswordWeakness(nextPassword);
    if (weakness) throw new HttpError(400, weakness);
    if (user.must_change_password === 1 && nextPassword === currentPassword) throw new HttpError(400, 'password.stillTemporary');
    if (!users.changePasswordHash(user.id, user.password_hash, await hashPassword(nextPassword))) {
      throw new HttpError(403, 'auth.wrongCurrentPassword');
    }
    sessions.destroyOthers(user.id, req.sessionId);
    res.status(204).end();
  });

  router.post('/sync-key', requireSession, async (req, res) => {
    assertNotBlocked(limiter, req);
    const { password } = parseWith(syncKeySchema, req.body);
    const current = req.user ? users.findById(req.user.id) : undefined;
    if (!current) throw new HttpError(401, 'auth.required');
    if (!(await checkPassword(current, password))) {
      limiter.recordFailure(clientKey(req));
      throw new HttpError(403, 'auth.wrongPassword');
    }
    // La valeur en clair est le « mot de passe » à saisir dans KOReader ; seul son MD5 (ce que KOReader envoie) est stocké.
    const syncKey = randomBytes(16).toString('hex');
    users.updateSyncKey(current.id, md5String(syncKey));
    res.json({ sync_key: syncKey });
  });

  return router;
}
