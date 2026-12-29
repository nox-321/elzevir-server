import type { Db } from '../db.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { FINGERPRINTS } from './annotations.js';
import { deviceFiles } from './device-files.js';
import { VISIBLE_ENTRY } from './library.js';

/** Valeurs venues des liseuses gardées par compte, une par liseuse et par fichier. */
const MAX_PER_USER = 50_000;

export interface Review {
  rating: number | null;
  review: string | null;
}

/** Note et avis d'un fichier sur une liseuse. */
export interface DeviceReview extends Review {
  /** En minuscules. */
  partial_md5: string;
}

/** Ce qu'une liseuse n'a pas encore d'un livre : `files`, ses copies ; `was`, la dernière note reçue d'elle. */
export interface DeviceMark {
  files: string[];
  read_at?: number;
  rating?: { set: number | null; was: number | null };
}

const FIELDS = ['rating', 'review'] as const;

/**
 * Notes et avis, privés : **toutes** les méthodes exigent `userId` et filtrent dessus, même pour un livre partagé. `updated_at` du
 * livre n'est pas touché : les autres clients croiraient que son fichier a changé.
 */
export class ReviewsRepo {
  constructor(
    private readonly db: Db,
    private readonly maxPerUser = MAX_PER_USER,
  ) {}

  /** `undefined` si le livre n'est pas visible. */
  find(userId: number, entryId: number): Review | undefined {
    return this.db.prepare<[number, number], Review>(`SELECT rating, review FROM library_entries WHERE ${VISIBLE_ENTRY}`).get(entryId, userId);
  }

  /** Saisie faite sur le site : seuls les champs donnés changent, `null` efface. `false` si le livre n'est pas visible. */
  save(userId: number, entryId: number, values: { [Field in keyof Review]?: Review[Field] | undefined }, now: number): boolean {
    const run = this.db.transaction((): boolean => {
      const current = this.find(userId, entryId);
      if (!current) return false;
      for (const field of FIELDS) {
        const value = values[field];
        if (value !== undefined && value !== current[field]) this.write(entryId, field, value, now, null);
      }
      return true;
    });
    return run.immediate();
  }

  /**
   * Enregistre l'envoi d'une liseuse (`''` : non identifiée) et retourne les empreintes laissées de côté : aucun livre du compte, ou
   * plusieurs. KOReader ne date pas ces valeurs : seule compte celle qui diffère de la dernière reçue de cette liseuse pour ce
   * fichier. Au tout premier envoi d'une liseuse, rien ne dit de quand elles datent : ce qui a été saisi sur le site reste, et la note
   * écartée est gardée sans date, pour que celle du site redescende.
   */
  receive(userId: number, deviceId: string, books: DeviceReview[], now: number): string[] {
    const run = this.db.transaction((): string[] => {
      const known = new Map(
        this.db
          .prepare<{ userId: number }, { partial_md5: string; id: number }>(`SELECT partial_md5, id FROM ${FINGERPRINTS}`)
          .all({ userId })
          .map(({ partial_md5: book, id }) => [book, id]),
      );
      const isFirst = !this.db.prepare('SELECT 1 FROM device_reviews WHERE user_id = ? AND device_id = ? LIMIT 1').get(userId, deviceId);
      const last = this.db.prepare<[number, string, string], Review & { rating_at: number | null }>(
        'SELECT rating, review, rating_at FROM device_reviews WHERE user_id = ? AND device_id = ? AND partial_md5 = ?',
      );
      const keep = this.db.prepare('INSERT OR REPLACE INTO device_reviews (user_id, device_id, partial_md5, rating, review, rating_at) VALUES (?, ?, ?, ?, ?, ?)');
      const find = this.db.prepare<[number], Review & { rating_device: string | null; review_device: string | null }>(
        'SELECT rating, review, rating_device, review_device FROM library_entries WHERE id = ?',
      );
      const ignored: string[] = [];
      for (const { partial_md5: book, ...received } of books) {
        const id = known.get(book);
        if (id === undefined) {
          ignored.push(book);
          continue;
        }
        const previous = last.get(userId, deviceId, book);
        const current = find.get(id)!;
        let ratedAt = received.rating === (previous?.rating ?? null) ? (previous?.rating_at ?? null) : now;
        for (const field of FIELDS) {
          const [value, before] = [received[field], previous?.[field] ?? null];
          if (value === before || value === current[field]) continue;
          const isOwn = current[`${field}_device`] === deviceId && current[field] === before;
          const typedOnSite = current[field] !== null && current[`${field}_device`] === null;
          if (value === null ? isOwn : !(isFirst && typedOnSite)) this.write(id, field, value, now, deviceId);
          else if (value !== null && field === 'rating') ratedAt = null;
        }
        keep.run(userId, deviceId, book, received.rating, received.review, ratedAt);
      }
      const { total } = this.db.prepare<[number], { total: number }>('SELECT COUNT(*) AS total FROM device_reviews WHERE user_id = ?').get(userId)!;
      if (total > this.maxPerUser) throw new HttpError(403, msg('reviews.quota', { max: this.maxPerUser }));
      return ignored;
    });
    return run.immediate();
  }

  /**
   * « Lu » et notes donnés sur le site, pour les copies que cette liseuse a. Une note n'y va que si elle a été saisie sur le site après
   * la dernière reçue de cette liseuse, ou si celle-ci n'a pas de date : la plus récente l'emporte.
   */
  marksFor(userId: number, deviceId: string): DeviceMark[] {
    const files = deviceFiles(this.db, userId, deviceId);
    const received = new Map(
      this.db
        .prepare<[number, string], { partial_md5: string; rating: number | null; rating_at: number | null }>(
          'SELECT partial_md5, rating, rating_at FROM device_reviews WHERE user_id = ? AND device_id = ?',
        )
        .all(userId, deviceId)
        .map((row) => [row.partial_md5, row]),
    );
    const entries = this.db
      .prepare<[number], { book_id: number; read_at: number | null; rating: number | null; rated_at: number | null }>(
        `SELECT book_id, CASE WHEN status = 'read' THEN read_on_site_at END AS read_at, rating,
                CASE WHEN rating_device IS NULL THEN rating_at END AS rated_at
           FROM library_entries WHERE user_id = ? AND (read_on_site_at IS NOT NULL OR rating_at IS NOT NULL) ORDER BY book_id`,
      )
      .all(userId);
    return entries.flatMap(({ book_id: book, read_at: readAt, rating, rated_at: ratedAt }): DeviceMark[] => {
      const groups = new Map<number | null | undefined, string[]>();
      for (const file of files.get(book) ?? []) {
        const last = received.get(file);
        const was = last?.rating ?? null;
        const isDue = ratedAt !== null && was !== rating && ratedAt >= (last?.rating_at ?? 0);
        const key = isDue ? was : undefined;
        groups.set(key, [...(groups.get(key) ?? []), file]);
      }
      return [...groups]
        .filter(([was]) => was !== undefined || readAt !== null)
        .map(([was, copies]) => ({ files: copies, ...(readAt !== null && { read_at: readAt }), ...(was !== undefined && { rating: { set: rating, was } }) }));
    });
  }

  private write(entryId: number, field: (typeof FIELDS)[number], value: number | string | null, now: number, deviceId: string | null): void {
    this.db.prepare(`UPDATE library_entries SET ${field} = ?, ${field}_at = ?, ${field}_device = ? WHERE id = ?`).run(value, now, deviceId, entryId);
  }
}
