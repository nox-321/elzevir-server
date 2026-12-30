import type { Db } from '../db.js';
import type { LanguageChoice } from '../i18n/languages.js';
import type { DateFormat, TimeFormat } from '../lib/date-formats.js';
import { HttpError } from '../lib/errors.js';
import type { BookFiles } from './books.js';
import { rememberRemovals } from './removals.js';

export type Role = 'admin' | 'member';

export interface UserRecord {
  id: number;
  username: string;
  password_hash: string;
  sync_key_md5: string;
  role: Role;
  /** `auto` ou un code de langue ; à lire avec `parseLanguageChoice`. */
  language: string;
  date_format: DateFormat;
  time_format: TimeFormat;
  /** 1 : le tome suivant d'un livre terminé est marqué à envoyer. */
  auto_next_volume: number;
  highlights_to_device: number;
  shelves_to_device: number;
  marks_to_device: number;
  show_guide: number;
  app_installed: number;
  /** 1 tant que le mot de passe est celui, temporaire, donné par un administrateur. */
  must_change_password: number;
  created_at: string;
}

/** Compte vu par un administrateur. */
export interface AccountSummary {
  id: number;
  username: string;
  role: Role;
  must_change_password: boolean;
  /** Livres détenus, hors corbeille puis dans la corbeille ; ceux que le compte voit sans les détenir ne comptent pas. */
  book_count: number;
  trash_count: number;
  /** Parmi eux, ceux qu'aucun autre compte ne détient : leur sort se décide à la suppression du compte. */
  sole_book_count: number;
  sole_trash_count: number;
}

/** Sort des livres que seul le compte supprimé détenait. */
export const BOOK_DISPOSALS = ['transfer', 'delete'] as const;
export type BookDisposal = (typeof BOOK_DISPOSALS)[number];

export interface DeletedAccount {
  username: string;
  /** Livres repris par l'administrateur (entrées de sa bibliothèque). */
  transferredIds: number[];
  /** Fichiers des livres effacés. */
  orphans: BookFiles[];
}

/** Réglages que le titulaire du compte peut changer. */
export interface AccountSettings {
  language: LanguageChoice;
  date_format: DateFormat;
  time_format: TimeFormat;
  auto_next_volume: boolean;
  /** Les surlignages du lecteur web sont envoyés aux liseuses. */
  highlights_to_device: boolean;
  /** Les étagères deviennent des collections sur les liseuses. */
  shelves_to_device: boolean;
  /** « Lu » et la note donnés sur le site sont reportés sur les liseuses. */
  marks_to_device: boolean;
  /** Guide « Pour commencer » dans la bibliothèque ; les administrateurs seuls le voient. */
  show_guide: boolean;
  /** Application déjà ouverte, installée, sur un téléphone ou une tablette. */
  app_installed: boolean;
}

export interface NewUser {
  username: string;
  passwordHash: string;
  syncKeyMd5: string;
  role: Role;
  /** Mot de passe temporaire, à changer à la première connexion ; `false` par défaut. */
  mustChangePassword?: boolean;
}

type AccountRow = Omit<AccountSummary, 'must_change_password'> & { must_change_password: number };

/** Condition sur l'entrée `e` : le compte détient le livre et aucun autre ne le détient, même à la corbeille. */
const SOLE_HOLDER = `e.held_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM library_entries other
  WHERE other.book_id = e.book_id AND other.user_id != e.user_id AND other.held_at IS NOT NULL)`;

const ACCOUNT_QUERY = `SELECT u.id, u.username, u.role, u.must_change_password,
       (SELECT COUNT(*) FROM library_entries e WHERE e.user_id = u.id AND e.held_at IS NOT NULL AND e.deleted_at IS NULL) AS book_count,
       (SELECT COUNT(*) FROM library_entries e WHERE e.user_id = u.id AND e.deleted_at IS NOT NULL) AS trash_count,
       (SELECT COUNT(*) FROM library_entries e WHERE e.user_id = u.id AND e.deleted_at IS NULL AND ${SOLE_HOLDER}) AS sole_book_count,
       (SELECT COUNT(*) FROM library_entries e WHERE e.user_id = u.id AND e.deleted_at IS NOT NULL AND ${SOLE_HOLDER}) AS sole_trash_count
  FROM users u`;

function toAccountSummary(row: AccountRow): AccountSummary {
  return { ...row, must_change_password: row.must_change_password === 1 };
}

export class UsersRepo {
  constructor(private readonly db: Db) {}

  count(): number {
    const row = this.db.prepare<[], { total: number }>('SELECT COUNT(*) AS total FROM users').get();
    return row?.total ?? 0;
  }

  findById(id: number): UserRecord | undefined {
    return this.db.prepare<[number], UserRecord>('SELECT * FROM users WHERE id = ?').get(id);
  }

  findByUsername(username: string): UserRecord | undefined {
    return this.db.prepare<[string], UserRecord>('SELECT * FROM users WHERE username = ?').get(username);
  }

  /** Le premier administrateur d'un serveur sans livres reçoit le guide « Pour commencer ». */
  create(user: NewUser): UserRecord {
    const result = this.db
      .prepare(
        `INSERT INTO users (username, password_hash, sync_key_md5, role, must_change_password, show_guide)
         VALUES (@username, @passwordHash, @syncKeyMd5, @role, @mustChange,
                 @role = 'admin' AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin') AND NOT EXISTS (SELECT 1 FROM books))`,
      )
      .run({
        username: user.username,
        passwordHash: user.passwordHash,
        syncKeyMd5: user.syncKeyMd5,
        role: user.role,
        mustChange: user.mustChangePassword ? 1 : 0,
      });
    const created = this.findById(Number(result.lastInsertRowid));
    if (!created) throw new Error("Création de l'utilisateur impossible.");
    return created;
  }

  /**
   * Mot de passe choisi par le titulaire. `false` si `previousHash` n'est plus le mot de passe actuel : un administrateur
   * l'a réinitialisé entre-temps, et sa réinitialisation l'emporte.
   */
  changePasswordHash(id: number, previousHash: string, passwordHash: string): boolean {
    const result = this.db
      .prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ? AND password_hash = ?')
      .run(passwordHash, id, previousHash);
    return result.changes > 0;
  }

  /** Les réglages absents de `settings` ne changent pas. */
  updateSettings(id: number, settings: { [Key in keyof AccountSettings]?: AccountSettings[Key] | undefined }): void {
    const flag = (value: boolean | undefined): number | null => (value === undefined ? null : Number(value));
    this.db
      .prepare(
        `UPDATE users SET language = COALESCE(?, language), date_format = COALESCE(?, date_format),
                time_format = COALESCE(?, time_format), auto_next_volume = COALESCE(?, auto_next_volume),
                highlights_to_device = COALESCE(?, highlights_to_device), shelves_to_device = COALESCE(?, shelves_to_device),
                marks_to_device = COALESCE(?, marks_to_device), show_guide = COALESCE(?, show_guide),
                app_installed = COALESCE(?, app_installed)
          WHERE id = ?`,
      )
      .run(
        settings.language ?? null,
        settings.date_format ?? null,
        settings.time_format ?? null,
        flag(settings.auto_next_volume),
        flag(settings.highlights_to_device),
        flag(settings.shelves_to_device),
        flag(settings.marks_to_device),
        flag(settings.show_guide),
        flag(settings.app_installed),
        id,
      );
  }

  updateSyncKey(id: number, syncKeyMd5: string): void {
    this.db.prepare('UPDATE users SET sync_key_md5 = ? WHERE id = ?').run(syncKeyMd5, id);
  }

  listAccounts(): AccountSummary[] {
    return this.db.prepare<[], AccountRow>(`${ACCOUNT_QUERY} ORDER BY u.username COLLATE NOCASE ASC`).all().map(toAccountSummary);
  }

  /** Compte créé par l'administrateur `actorId`, avec un mot de passe temporaire. */
  createAccount(actorId: number, user: Omit<NewUser, 'mustChangePassword'>): AccountSummary {
    const run = this.db.transaction((): AccountSummary => {
      this.assertAdmin(actorId);
      if (this.findByUsername(user.username)) throw new HttpError(409, 'account.usernameTaken');
      return this.findAccount(this.create({ ...user, mustChangePassword: true }).id);
    });
    return run.immediate();
  }

  /** Pose un mot de passe temporaire et ferme toutes les sessions du compte ; un déclencheur révoque l'accès de ses liseuses associées. La clé de synchronisation ne change pas. */
  resetPassword(actorId: number, id: number, passwordHash: string): AccountSummary {
    const run = this.db.transaction((): AccountSummary => {
      this.assertManageable(actorId, id);
      this.db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(passwordHash, id);
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      return this.findAccount(id);
    });
    return run.immediate();
  }

  /** Noms des comptes, pour choisir avec qui partager. */
  listNames(): Array<{ id: number; username: string }> {
    return this.db.prepare<[], { id: number; username: string }>('SELECT id, username FROM users ORDER BY username COLLATE NOCASE').all();
  }

  setRole(actorId: number, id: number, role: Role): AccountSummary {
    const run = this.db.transaction((): AccountSummary => {
      this.assertManageable(actorId, id);
      if (role !== 'admin') this.assertOtherAdmin(id);
      this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
      return this.findAccount(id);
    });
    return run.immediate();
  }

  /**
   * Supprime un compte. Sessions, bibliothèque, étagères, progression, polices, sauvegardes et inventaires de liseuse partent en cascade. Les
   * livres détenus aussi par un autre compte lui restent ; les autres sont effacés pour tous, sauf si `actorId` les
   * reprend. Un livre repris (corbeille comprise) garde son fichier, sa fiche, son partage et la date qui dit qui l'a
   * ajouté, mais arrive comme un livre neuf : le statut, l'envoi à la liseuse et la date d'ajout étaient propres à
   * l'ancien compte. Si `actorId` le voyait déjà, il garde son propre état.
   * Les empreintes des fichiers envoyés suivent les livres repris. En mode commun, effacer les livres vaut suppression pour
   * tous : aucune liseuse ne les renvoie.
   */
  deleteAccount(actorId: number, id: number, books: BookDisposal): DeletedAccount {
    const run = this.db.transaction((): DeletedAccount => {
      const { username } = this.assertManageable(actorId, id);
      this.assertOtherAdmin(id);
      const transferredIds =
        books === 'transfer'
          ? this.db
              .prepare<[number, number], { id: number }>(
                `INSERT INTO library_entries (user_id, book_id, held_at, shared, since_md5, deleted_at)
                 SELECT ?, e.book_id, e.held_at, e.shared, e.since_md5, e.deleted_at FROM library_entries e
                  WHERE e.user_id = ? AND ${SOLE_HOLDER} ORDER BY e.id
                 ON CONFLICT (user_id, book_id) DO UPDATE
                   SET held_at = excluded.held_at, shared = excluded.shared, since_md5 = excluded.since_md5,
                       deleted_at = excluded.deleted_at
                 RETURNING id`,
              )
              .all(actorId, id)
              .map((row) => row.id)
          : [];
      if (books === 'transfer') {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO entry_shares (entry_id, user_id)
             SELECT k.id, s.user_id FROM library_entries k JOIN library_entries e ON e.book_id = k.book_id AND e.user_id = ?
               JOIN entry_shares s ON s.entry_id = e.id
              WHERE k.id IN (SELECT value FROM json_each(?)) AND s.user_id != k.user_id`,
          )
          .run(id, JSON.stringify(transferredIds));
        this.db
          .prepare(
            `INSERT OR IGNORE INTO uploaded_files (user_id, hash_md5, partial_md5, book_id, edition, same_text)
             SELECT e.user_id, f.hash_md5, f.partial_md5, f.book_id, f.edition, f.same_text
               FROM uploaded_files f JOIN library_entries e ON e.book_id = f.book_id
              WHERE f.user_id = ? AND e.id IN (SELECT value FROM json_each(?))`,
          )
          .run(id, JSON.stringify(transferredIds));
      } else {
        const sole = this.db
          .prepare<[number], { book_id: number }>(`SELECT e.book_id FROM library_entries e WHERE e.user_id = ? AND ${SOLE_HOLDER}`)
          .all(id);
        rememberRemovals(this.db, id, sole.map((row) => row.book_id));
      }
      const orphans = this.db
        .prepare<[number], BookFiles>(
          `DELETE FROM books WHERE id IN (SELECT e.book_id FROM library_entries e WHERE e.user_id = ? AND ${SOLE_HOLDER})
           RETURNING file_path, cover_path`,
        )
        .all(id);
      this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
      return { username, transferredIds, orphans };
    });
    return run.immediate();
  }

  private findAccount(id: number): AccountSummary {
    const row = this.db.prepare<[number], AccountRow>(`${ACCOUNT_QUERY} WHERE u.id = ?`).get(id);
    if (!row) throw new HttpError(404, 'account.notFound');
    return toAccountSummary(row);
  }

  /** L'auteur de la demande a pu perdre ses droits depuis le contrôle de sa session. */
  private assertAdmin(actorId: number): void {
    if (this.findById(actorId)?.role !== 'admin') throw new HttpError(403, 'auth.adminOnly');
  }

  /** Compte sur lequel `actorId` peut agir : tout autre que le sien. */
  private assertManageable(actorId: number, id: number): UserRecord {
    this.assertAdmin(actorId);
    if (actorId === id) throw new HttpError(409, 'account.self');
    const user = this.findById(id);
    if (!user) throw new HttpError(404, 'account.notFound');
    return user;
  }

  private assertOtherAdmin(id: number): void {
    const other = this.db.prepare<[number], { id: number }>("SELECT id FROM users WHERE role = 'admin' AND id != ? LIMIT 1").get(id);
    if (!other) throw new HttpError(409, 'account.lastAdmin');
  }
}
