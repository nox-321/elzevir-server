import type { Db } from '../db.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { LIBRARY, VISIBLE_ENTRY } from './library.js';
import { flagNextVolume } from './next-volume.js';
import type { DeviceView } from './sends.js';

/** Nombre maximal de documents suivis par utilisateur. */
export const MAX_DOCUMENTS_PER_USER = 5_000;

/** Seuils de progression qui font avancer l'état de lecture. */
export const READING_THRESHOLD = 0.005;
export const READ_THRESHOLD = 0.99;

export interface ProgressRecord {
  document: string;
  progress: string;
  percentage: number;
  device: string;
  device_id: string;
  /** Epoch en secondes. */
  updated_at: number;
}

export type BookProgress = Pick<ProgressRecord, 'percentage' | 'device' | 'updated_at'>;

/** Nom d'appareil affiché pour une position venue du lecteur web. */
export const WEB_DEVICE = 'Web';
/** Identifiant qu'aucune liseuse ne porte : KOReader ignore les positions qui portent le sien. */
const WEB_DEVICE_ID = 'elzevir-web';

/** Position dans l'EPUB : `cfi` est exact, `href` et `progression` (dans ce fichier) servent de repli. */
export interface WebLocator {
  href: string;
  progression: number;
  cfi: string;
  /** Même endroit pour KOReader, calculé par le lecteur web ; absent d'une position enregistrée avant la 1.6.1. */
  device?: DeviceAnchor | null | undefined;
}

export interface DeviceAnchor {
  /** XPointer ; `null` si la conversion n'est pas certaine. */
  xpointer: string | null;
  /** Début de la page. */
  text: string;
  /** Numéro du fichier dans le fil de lecture, à partir de 1, et part de ce fichier. */
  fragment: number;
  fragment_progress: number;
}

/** Position du lecteur web, telle que le module la reçoit. */
export interface WebPosition {
  percentage: number;
  text: string | null;
  fragment: number | null;
  fragment_progress: number | null;
  progress: string | null;
  updated_at: number;
}

export interface PositionText {
  book: string;
  progress: string;
  text: string | null;
}

/** Position dans une bande dessinée ; `page` commence à 1. */
export interface ComicLocator {
  page: number;
  pages: number;
}

export interface WebProgress {
  percentage: number;
  locator: WebLocator | ComicLocator;
  /** Epoch en secondes. */
  updated_at: number;
}

/** La plus récente des deux progressions ; à date égale, celle du web, qui est exacte. */
export function latestProgress(
  device: BookProgress | undefined,
  web: Pick<WebProgress, 'percentage' | 'updated_at'> | undefined,
): BookProgress | undefined {
  if (!web || (device && device.updated_at > web.updated_at)) return device;
  return { percentage: web.percentage, device: WEB_DEVICE, updated_at: web.updated_at };
}

/** Numéro de page envoyé par KOReader pour un livre à pages fixes ; `null` si ce n'en est pas un. */
export function parsePage(progress: string): number | null {
  return /^[1-9]\d{0,5}$/.test(progress) ? Number(progress) : null;
}

/** KOReader arrondit ses pourcentages à quatre décimales. */
const PERCENTAGE_STEP = 0.0001;

/**
 * Page à indiquer à la liseuse. D'ordinaire la même ; KOReader peut toutefois compter d'autres images (fichiers cachés de
 * macOS, formats qu'Elzevir n'affiche pas) : son dernier envoi le révèle, et la page est alors ramenée à son compte.
 */
export function toDevicePage({ page, pages }: ComicLocator, device: Pick<ProgressRecord, 'progress' | 'percentage'> | undefined): number {
  const devicePage = device ? parsePage(device.progress) : null;
  if (!device || devicePage === null || device.percentage === 0) return page;
  if (Math.abs(devicePage / pages - device.percentage) <= PERCENTAGE_STEP) return page;
  const devicePages = Math.max(devicePage, Math.round(devicePage / device.percentage));
  return Math.max(1, Math.round((page / pages) * devicePages));
}

/** Tous les fichiers du livre `@bookId`, visible ou à la corbeille, y compris les versions que le compte n'a pas connues. */
const PROGRESS_FILES = `
  SELECT h.hash_md5, h.partial_md5, NULL AS edition, 1 AS same_text FROM document_hashes h JOIN ${LIBRARY} b ON b.book_id = h.book_id
   WHERE b.id = @bookId AND b.user_id = @userId
  UNION
  SELECT f.hash_md5, f.partial_md5, f.edition, f.same_text FROM uploaded_files f
    JOIN ${LIBRARY} b ON b.book_id = f.book_id AND b.user_id = f.user_id WHERE b.id = @bookId AND b.user_id = @userId`;

const PROGRESS_COLUMNS = 'p.document, p.progress, p.percentage, p.device, p.device_id, p.updated_at';

/**
 * Progression kosync, rangée par (utilisateur, document), et position du lecteur web, rangée par (utilisateur, livre).
 * La seconde n'est renvoyée à la liseuse que si elle s'y traduit : page d'une bande dessinée, ou XPointer certain. **Toutes** les méthodes exigent `userId` et filtrent dessus.
 * Le rattachement à un livre se fait à la lecture, sur tous les hashs connus du livre et sur les fichiers que ce compte a envoyés (`uploaded_files`) : une réécriture de l'EPUB ne
 * demande donc aucune recopie, même si le livre a été corrigé par un autre compte. `bookId` désigne toujours
 * l'entrée de bibliothèque ; `web_progress` range le livre commun. Les MD5 sont attendus en minuscules.
 */
export class ProgressRepo {
  constructor(
    private readonly db: Db,
    private readonly maxDocuments = MAX_DOCUMENTS_PER_USER,
  ) {}

  /**
   * Livre de l'utilisateur dont un hash (partiel ou complet, courant ou alias) correspond. Un hash partiel pouvant être
   * partagé : les livres hors corbeille d'abord, puis le plus récemment modifié.
   */
  findBookId(userId: number, document: string): number | undefined {
    return this.db
      .prepare<{ userId: number; document: string }, { id: number }>(
        `SELECT b.id FROM ${LIBRARY} b
          WHERE b.user_id = @userId AND b.book_id IN (
            SELECT book_id FROM document_hashes WHERE partial_md5 = @document OR hash_md5 = @document
            UNION
            SELECT book_id FROM uploaded_files WHERE user_id = @userId AND (partial_md5 = @document OR hash_md5 = @document))
          ORDER BY (b.deleted_at IS NOT NULL) ASC, b.updated_at DESC, b.id DESC
          LIMIT 1`,
      )
      .get({ userId, document })?.id;
  }

  /** Progression la plus récente envoyée par une liseuse, parmi tous les hashs d'un livre de l'utilisateur. */
  findForBook(userId: number, bookId: number): ProgressRecord | undefined {
    // À date égale (résolution d'une seconde), `rowid` départage : `record` réinsère la ligne à chaque envoi.
    return this.db
      .prepare<{ userId: number; bookId: number }, ProgressRecord>(
        `WITH hashes AS (
           SELECT h.hash_md5, h.partial_md5 FROM document_hashes h
             JOIN ${LIBRARY} b ON b.book_id = h.book_id
            WHERE b.id = @bookId AND b.user_id = @userId
           UNION
           SELECT f.hash_md5, f.partial_md5 FROM uploaded_files f
             JOIN ${LIBRARY} b ON b.book_id = f.book_id AND b.user_id = f.user_id
            WHERE b.id = @bookId AND b.user_id = @userId
         )
         SELECT ${PROGRESS_COLUMNS} FROM kosync_progress p
          WHERE p.user_id = @userId
            AND p.document IN (SELECT hash_md5 FROM hashes
                               UNION SELECT partial_md5 FROM hashes WHERE partial_md5 IS NOT NULL)
          ORDER BY p.updated_at DESC, p.rowid DESC
          LIMIT 1`,
      )
      .get({ userId, bookId });
  }

  /** Position du lecteur web pour un livre de l'utilisateur. */
  findWeb(userId: number, bookId: number): WebProgress | undefined {
    const row = this.db
      .prepare<{ userId: number; bookId: number }, Omit<WebProgress, 'locator'> & { locator: string }>(
        `SELECT w.percentage, w.locator, w.updated_at FROM web_progress w
           JOIN ${LIBRARY} b ON b.book_id = w.book_id AND b.user_id = w.user_id
          WHERE w.user_id = @userId AND b.id = @bookId`,
      )
      .get({ userId, bookId });
    return row && { ...row, locator: JSON.parse(row.locator) as WebProgress['locator'] };
  }

  /** Progression à afficher pour un livre : liseuse ou lecteur web, la plus récente des deux. */
  latestForBook(userId: number, bookId: number): BookProgress | undefined {
    return latestProgress(this.findForBook(userId, bookId), this.findWeb(userId, bookId));
  }

  /**
   * Enregistre la position du lecteur web et fait avancer l'état du livre, dans une seule transaction. `false` si le
   * livre n'existe pas ou n'est pas visible par ce compte. `isLate` : position prise hors ligne, sans effet si un autre navigateur en a
   * enregistré une depuis ; datée du moment de la lecture, elle ne passe pas non plus devant celle, plus récente, d'une liseuse.
   */
  recordWeb(userId: number, bookId: number, entry: WebProgress, isLate = false): boolean {
    const run = this.db.transaction((): boolean => {
      if (isLate && (this.findWeb(userId, bookId)?.updated_at ?? 0) > entry.updated_at) return true;
      const { changes } = this.db
        .prepare(
          `INSERT OR REPLACE INTO web_progress (user_id, book_id, percentage, locator, updated_at)
           SELECT user_id, book_id, ?, ?, ? FROM ${LIBRARY} WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
        )
        .run(entry.percentage, JSON.stringify(entry.locator), entry.updated_at, bookId, userId);
      if (changes === 0) return false;
      if (this.advanceStatus(userId, bookId, entry.percentage) === 'read') {
        this.db.prepare('UPDATE library_entries SET read_on_site_at = ? WHERE id = ? AND user_id = ?').run(entry.updated_at, bookId, userId);
        flagNextVolume(this.db, userId, bookId);
      }
      return true;
    });
    return run();
  }

  /**
   * Comme `latestForBook`, pour plusieurs livres et en deux requêtes. Les livres sans progression (ou hors du
   * périmètre de l'utilisateur) sont absents du résultat.
   */
  mapByBookIds(userId: number, bookIds: number[]): Map<number, BookProgress> {
    const map = new Map<number, BookProgress>();
    if (bookIds.length === 0) return map;

    const placeholders = bookIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare<Array<number>, BookProgress & { book_id: number }>(
        `WITH hashes AS (
           SELECT b.id AS book_id, h.hash_md5, h.partial_md5 FROM document_hashes h
             JOIN ${LIBRARY} b ON b.book_id = h.book_id
            WHERE b.user_id = ? AND b.id IN (${placeholders})
           UNION
           SELECT b.id, f.hash_md5, f.partial_md5 FROM uploaded_files f
             JOIN ${LIBRARY} b ON b.book_id = f.book_id AND b.user_id = f.user_id
            WHERE b.user_id = ? AND b.id IN (${placeholders})
         ),
         documents AS (
           SELECT book_id, hash_md5 AS document FROM hashes
           UNION
           SELECT book_id, partial_md5 FROM hashes WHERE partial_md5 IS NOT NULL
         ),
         ranked AS (
           SELECT d.book_id, p.percentage, p.device, p.updated_at,
                  ROW_NUMBER() OVER (PARTITION BY d.book_id ORDER BY p.updated_at DESC, p.rowid DESC) AS position
             FROM documents d
             JOIN kosync_progress p ON p.user_id = ? AND p.document = d.document
         )
         SELECT book_id, percentage, device, updated_at FROM ranked WHERE position = 1`,
      )
      .all(userId, ...bookIds, userId, ...bookIds, userId);

    for (const { book_id: bookId, ...progress } of rows) map.set(bookId, progress);

    const webRows = this.db
      .prepare<number[], Pick<WebProgress, 'percentage' | 'updated_at'> & { book_id: number }>(
        `SELECT b.id AS book_id, w.percentage, w.updated_at FROM web_progress w
           JOIN ${LIBRARY} b ON b.book_id = w.book_id AND b.user_id = w.user_id
          WHERE w.user_id = ? AND b.id IN (${placeholders})`,
      )
      .all(userId, ...bookIds);
    for (const { book_id: bookId, ...web } of webRows) {
      const latest = latestProgress(map.get(bookId), web);
      if (latest) map.set(bookId, latest);
    }
    return map;
  }

  /**
   * Progression à renvoyer pour un document : celle du livre correspondant si l'on en trouve un, sinon la ligne du
   * document lui-même. `document` vaut toujours celui demandé. La position du lecteur web l'emporte si elle est la plus
   * récente et si la liseuse peut la suivre. Une position prise dans un doublon fusionné au contenu différent n'est pas donnée : ses repères
   * mèneraient ailleurs dans ce fichier-ci.
   */
  resolve(userId: number, document: string): ProgressRecord | undefined {
    const bookId = this.findBookId(userId, document);
    if (bookId === undefined) return this.findDocument(userId, document);
    const merged = this.findOtherText(userId, document);
    const row = this.findPosition(userId, bookId, merged);
    const web = merged === null ? this.findWeb(userId, bookId) : undefined;
    if (web && (!row || row.updated_at <= web.updated_at)) {
      const { percentage, updated_at, locator } = web;
      const progress = 'page' in locator ? String(toDevicePage(locator, row)) : locator.device?.xpointer;
      if (progress) return { document, progress, percentage, device: WEB_DEVICE, device_id: WEB_DEVICE_ID, updated_at };
    }
    return row ? { ...row, document } : undefined;
  }

  /** Position du lecteur web pour ce fichier ; `null` si une liseuse a envoyé la sienne depuis, ou si le texte n'est pas le même. */
  webPosition(userId: number, document: string): WebPosition | null {
    const bookId = this.findBookId(userId, document);
    if (bookId === undefined || this.findOtherText(userId, document) !== null) return null;
    const web = this.findWeb(userId, bookId);
    const latest = this.findForBook(userId, bookId);
    if (!web || 'page' in web.locator || (latest && latest.updated_at > web.updated_at)) return null;
    const { percentage, updated_at, locator } = web;
    const { xpointer = null, text = null, fragment = null, fragment_progress = null } = locator.device ?? {};
    return { percentage, text, fragment, fragment_progress, progress: xpointer, updated_at };
  }

  /**
   * Dernière position d'une liseuse, avec le début de sa page si elle l'a envoyé. `progress` est vide si elle a été prise dans un
   * doublon fusionné au contenu différent : ses repères mèneraient ailleurs dans ce livre.
   */
  devicePosition(userId: number, bookId: number): (ProgressRecord & { text: string | null }) | undefined {
    const found = this.findForBook(userId, bookId);
    if (!found) return undefined;
    const row = this.db
      .prepare<{ userId: number; bookId: number; progress: string }, { text: string }>(
        `SELECT t.text FROM position_texts t WHERE t.user_id = @userId AND t.progress = @progress
            AND t.document IN (SELECT partial_md5 FROM (${PROGRESS_FILES})) ORDER BY t.updated_at DESC LIMIT 1`,
      )
      .get({ userId, bookId, progress: found.progress });
    const elsewhere = this.findOtherText(userId, found.document) !== null;
    return { ...found, progress: elsewhere ? '' : found.progress, text: row?.text ?? null };
  }

  /** Garde le début de page de chaque fichier. Retourne les empreintes que le compte ne connaît pas. */
  recordTexts(userId: number, deviceId: string, entries: PositionText[], now: number): string[] {
    const run = this.db.transaction((): string[] => {
      const save = this.db.prepare(
        `INSERT OR REPLACE INTO position_texts (user_id, document, device_id, progress, text, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const forget = this.db.prepare('DELETE FROM position_texts WHERE user_id = ? AND document = ? AND device_id = ?');
      const ignored: string[] = [];
      for (const { book, progress, text } of entries) {
        if (this.findBookId(userId, book) === undefined) ignored.push(book);
        else if (text === null) forget.run(userId, book, deviceId);
        else save.run(userId, book, deviceId, progress, text, now);
      }
      return ignored;
    });
    return run.immediate();
  }

  /**
   * Enregistre un envoi de la liseuse et fait avancer l'état du livre correspondant, dans une seule transaction.
   * Un document inconnu est accepté ; `403` au-delà de `maxDocuments` documents pour l'utilisateur. `view` : liseuse d'où vient
   * l'envoi ; un livre terminé lui fait envoyer le tome suivant.
   */
  record(userId: number, entry: ProgressRecord, view: DeviceView = null): void {
    const run = this.db.transaction((): void => {
      if (!this.findDocument(userId, entry.document) && this.countDocuments(userId) >= this.maxDocuments) {
        throw new HttpError(403, msg('kosync.tooManyDocuments', { max: this.maxDocuments }));
      }
      this.db
        .prepare(
          `INSERT OR REPLACE INTO kosync_progress (user_id, document, progress, percentage, device, device_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(userId, entry.document, entry.progress, entry.percentage, entry.device, entry.device_id, entry.updated_at);
      const bookId = this.findBookId(userId, entry.document);
      if (bookId !== undefined && this.advanceStatus(userId, bookId, entry.percentage) === 'read') flagNextVolume(this.db, userId, bookId, view);
    });
    run();
  }

  /**
   * Aligne l'état de livres fraîchement ajoutés, ou repris d'un autre compte, sur la progression de `userId`, s'il en a une.
   * Ils ont été lus auparavant : leur tome suivant n'est pas marqué.
   */
  alignStatuses(userId: number, bookIds: number[]): void {
    const run = this.db.transaction((): void => {
      for (const bookId of bookIds) {
        const latest = this.latestForBook(userId, bookId);
        if (latest && this.advanceStatus(userId, bookId, latest.percentage) === 'read') {
          this.db.prepare('UPDATE library_entries SET finished_at = ? WHERE id = ? AND user_id = ?').run(latest.updated_at, bookId, userId);
        }
      }
    });
    run();
  }

  /** Doublon fusionné, au contenu différent de celui du livre, dont ce document est un fichier. */
  private findOtherText(userId: number, document: string): string | null {
    return (
      this.db
        .prepare<{ userId: number; document: string }, { edition: string | null }>(
          `SELECT f.edition FROM uploaded_files f
            WHERE f.user_id = @userId AND (f.partial_md5 = @document OR f.hash_md5 = @document) AND NOT f.same_text
              AND NOT EXISTS (SELECT 1 FROM document_hashes h WHERE h.book_id = f.book_id AND (h.partial_md5 = @document OR h.hash_md5 = @document))
            LIMIT 1`,
        )
        .get({ userId, document })?.edition ?? null
    );
  }

  /** Dernière position prise dans un fichier de l'édition `merged` (`null` : le livre lui-même). */
  private findPosition(userId: number, bookId: number, merged: string | null): ProgressRecord | undefined {
    return this.db
      .prepare<{ userId: number; bookId: number; merged: string | null }, ProgressRecord>(
        `WITH files AS (SELECT hash_md5, partial_md5, CASE WHEN same_text THEN NULL ELSE edition END AS edition
                          FROM (${PROGRESS_FILES})),
              documents AS (SELECT hash_md5 AS document, edition FROM files
                            UNION SELECT partial_md5, edition FROM files WHERE partial_md5 IS NOT NULL)
         SELECT ${PROGRESS_COLUMNS} FROM kosync_progress p JOIN documents d ON d.document = p.document
          WHERE p.user_id = @userId AND d.edition IS @merged
          ORDER BY p.updated_at DESC, p.rowid DESC
          LIMIT 1`,
      )
      .get({ userId, bookId, merged });
  }

  private findDocument(userId: number, document: string): ProgressRecord | undefined {
    return this.db
      .prepare<[number, string], ProgressRecord>(
        `SELECT ${PROGRESS_COLUMNS} FROM kosync_progress p WHERE p.user_id = ? AND p.document = ?`,
      )
      .get(userId, document);
  }

  private countDocuments(userId: number): number {
    const row = this.db
      .prepare<[number], { total: number }>('SELECT COUNT(*) AS total FROM kosync_progress WHERE user_id = ?')
      .get(userId);
    return row?.total ?? 0;
  }

  /**
   * L'état n'avance que dans un sens et `archived` n'est jamais modifié. `updated_at` n'est volontairement pas touché :
   * il alimente `updated` et `Last-Modified` côté OPDS, alors que le fichier n'a pas changé. La source « kosync »
   * veut dire « automatique » : le lecteur web l'utilise aussi (la contrainte de la table n'admet pas d'autre valeur).
   * Retourne le nouvel état, `null` s'il n'a pas changé.
   */
  private advanceStatus(userId: number, bookId: number, percentage: number): 'reading' | 'read' | null {
    if (percentage < READING_THRESHOLD) return null;
    const next = percentage >= READ_THRESHOLD ? 'read' : 'reading';
    const from = next === 'read' ? "'to_read', 'reading'" : "'to_read'";
    const { changes } = this.db
      .prepare(
        `UPDATE library_entries SET status = ?, status_source = 'kosync'
          WHERE ${VISIBLE_ENTRY} AND status IN (${from})`,
      )
      .run(next, bookId, userId);
    return changes > 0 ? next : null;
  }
}
