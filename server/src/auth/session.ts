import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Db } from '../db.js';
import { HttpError } from '../lib/errors.js';
import type { Role } from '../repos/users.js';

export const SESSION_COOKIE = 'elzevir_session';

export interface AuthUser {
  id: number;
  username: string;
  role: Role;
  /** `auto` ou un code de langue ; à lire avec `parseLanguageChoice`. */
  language: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionId?: string;
      /** Requête authentifiée par l'accès d'une liseuse : faux s'il a été révoqué depuis. */
      isAccessValid?: () => boolean;
      /** Accès de cette liseuse ; absent pour une liseuse non reconnue (mot de passe du compte, clé de synchronisation). */
      deviceTokenId?: number;
    }
  }
}

function isHttps(req: Request): boolean {
  const forwarded = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  return forwarded === 'https' || req.secure;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) return decodeURIComponent(part.slice(separator + 1).trim());
  }
  return null;
}

/** Sessions persistées en base ; l'identifiant voyage dans un cookie signé (HMAC-SHA256). */
export class SessionService {
  constructor(
    private readonly db: Db,
    private readonly secret: Buffer,
    private readonly ttlDays: number,
  ) {}

  /** Lit (ou crée, en 0600) le secret de signature persistant dans le dossier de données. */
  static loadSecret(dataDir: string): Buffer {
    const file = path.join(dataDir, 'session.secret');
    if (existsSync(file)) return Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
    const secret = randomBytes(32);
    writeFileSync(file, secret.toString('hex'), { mode: 0o600 });
    return secret;
  }

  private sign(id: string): string {
    return createHmac('sha256', this.secret).update(id).digest('base64url');
  }

  private unsign(cookieValue: string): string | null {
    const dot = cookieValue.lastIndexOf('.');
    if (dot <= 0) return null;
    const id = cookieValue.slice(0, dot);
    const expected = Buffer.from(this.sign(id));
    const received = Buffer.from(cookieValue.slice(dot + 1));
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;
    return id;
  }

  create(userId: number): { cookieValue: string; maxAgeMs: number } {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run();
    const id = randomBytes(32).toString('hex');
    this.db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, datetime('now', ?))")
      .run(id, userId, `+${this.ttlDays} days`);
    return { cookieValue: `${id}.${this.sign(id)}`, maxAgeMs: this.ttlDays * 24 * 60 * 60 * 1000 };
  }

  /**
   * Utilisateur associé à un cookie valide (signature correcte, session non expirée), sinon `null`. Le compte est relu à
   * chaque requête : un changement de rôle vaut aussitôt.
   */
  resolve(cookieValue: string | null): { user: AuthUser; sessionId: string; mustChangePassword: boolean } | null {
    if (!cookieValue) return null;
    const id = this.unsign(cookieValue);
    if (!id) return null;
    const row = this.db
      .prepare<[string], AuthUser & { must_change_password: number }>(
        `SELECT u.id AS id, u.username AS username, u.role AS role, u.language AS language,
                u.must_change_password AS must_change_password
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.id = ? AND s.expires_at > datetime('now')`,
      )
      .get(id);
    if (!row) return null;
    const { must_change_password: mustChangePassword, ...user } = row;
    return { user, sessionId: id, mustChangePassword: mustChangePassword === 1 };
  }

  destroy(sessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  }

  /** Ferme toutes les sessions de l'utilisateur sauf `keepSessionId`. */
  destroyOthers(userId: number, keepSessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepSessionId);
  }

  setCookie(req: Request, res: Response, session: { cookieValue: string; maxAgeMs: number }): void {
    res.cookie(SESSION_COOKIE, session.cookieValue, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttps(req),
      maxAge: session.maxAgeMs,
      path: '/',
    });
  }

  clearCookie(req: Request, res: Response): void {
    res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: isHttps(req), path: '/' });
  }

  /**
   * Middleware : exige une session valide et expose `req.user`. Un compte au mot de passe temporaire est refusé, sauf
   * avec `allowTemporaryPassword`, réservé à ce qui lui permet d'en choisir un autre.
   */
  requireSession({ allowTemporaryPassword = false } = {}): RequestHandler {
    return (req: Request, _res: Response, next: NextFunction): void => {
      const resolved = this.resolve(readCookie(req.headers.cookie, SESSION_COOKIE));
      if (!resolved) throw new HttpError(401, 'auth.required');
      if (resolved.mustChangePassword && !allowTemporaryPassword) throw passwordChangeRequired();
      req.user = resolved.user;
      req.sessionId = resolved.sessionId;
      next();
    };
  }
}

/** Refus opposé à un compte dont le mot de passe est encore temporaire ; `code` permet au front de le reconnaître. */
export function passwordChangeRequired(): HttpError {
  return new HttpError(403, 'auth.passwordChangeRequired', { code: 'password_change_required' });
}

/** Middleware : réservé au rôle `admin` (à placer après `requireSession`). */
export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (req.user?.role !== 'admin') throw new HttpError(403, 'auth.adminOnly');
  next();
}
