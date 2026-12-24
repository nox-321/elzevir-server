import type { Request } from 'express';
import { HttpError } from '../lib/errors.js';
import type { UserRecord, UsersRepo } from '../repos/users.js';
import { assertNotBlocked, clientKey, type AttemptLimiter } from './bruteforce.js';
import { verifyPassword } from './password.js';

/** Le compte est relu après le calcul : il a pu être supprimé, ou son mot de passe réinitialisé, entre-temps. */
export async function isCurrentPassword(users: UsersRepo, user: UserRecord, password: string): Promise<boolean> {
  return (await verifyPassword(user.password_hash, password)) && users.findById(user.id)?.password_hash === user.password_hash;
}

/** Mot de passe redemandé au compte connecté avant une action sensible : une session volée ne suffit pas. */
export async function confirmPassword(
  { users, limiter }: { users: UsersRepo; limiter: AttemptLimiter },
  req: Request,
  password: string,
): Promise<UserRecord> {
  assertNotBlocked(limiter, req);
  const user = req.user ? users.findById(req.user.id) : undefined;
  if (!user) throw new HttpError(401, 'auth.required');
  if (!(await isCurrentPassword(users, user, password))) {
    limiter.recordFailure(clientKey(req));
    throw new HttpError(403, 'auth.wrongPassword');
  }
  return user;
}
