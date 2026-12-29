import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import { md5String } from '../epub/hash.js';
import { msg } from '../i18n/text.js';
import { HttpError } from '../lib/errors.js';
import { deviceFiles } from './device-files.js';

/** Surlignages faits sur le site et conservés par compte. */
export const MAX_SITE_HIGHLIGHTS = 20_000;

/** Ce qui se modifie d'un surlignage. `color` : `null` d'une liseuse qui ne l'a pas envoyée. */
export interface Marking {
  note: string | null;
  color: string | null;
}

export interface NewHighlight {
  cfi: string;
  pos0: string | null;
  pos1: string | null;
  section: number;
  fraction: number;
  text: string;
  note: string | null;
  color: string;
  chapter: string | null;
}

export interface SiteHighlight extends Omit<NewHighlight, 'cfi'> {
  id: number;
  uuid: string;
  user_id: number;
  book_id: number;
  cfi: string | null;
  drawer: string;
  created_at: number;
  revision: number;
  deleted_at: number | null;
}

type CopyState = 'added' | 'linking' | 'conflict' | 'removed' | 'refused';
interface Copy extends Marking {
  highlight_id: number;
  state: CopyState;
}

export interface AnnotationEdit extends Marking {
  id: number;
  book_id: number;
  device_id: string;
  pos0: string;
  pos1: string;
  created_at: string;
  action: 'update' | 'delete';
  was_note: string | null;
  was_color: string | null;
  revision: number;
  applied: 0 | 1;
}

interface Offer extends Marking {
  highlight_id: number | null;
  edit_id: number | null;
  action: 'add' | 'update' | 'delete';
  was_note: string | null;
  was_color: string | null;
}

/** Surlignage tel qu'une liseuse l'envoie. */
export interface DeviceHighlight extends Marking {
  pos0: string | null;
  pos1: string | null;
  created_at: string | null;
  /** Identifiant du surlignage du site dont il est la copie. */
  id: string | null;
}

export const CHANGE_RESULTS = ['applied', 'exists', 'conflict', 'missing', 'invalid'] as const;
export type ChangeResult = (typeof CHANGE_RESULTS)[number];

const sameNote = (a: Pick<Marking, 'note'>, b: Pick<Marking, 'note'>): boolean => (a.note ?? '') === (b.note ?? '');
/** Une couleur que la liseuse n'a pas dite ne prouve aucun changement. */
const same = (a: Marking, b: Marking): boolean => sameNote(a, b) && (a.color === null || b.color === null || a.color === b.color);
const wasOf = ({ was_note: note, was_color: color }: { was_note: string | null; was_color: string | null }): Marking => ({ note, color });

const editKey = (item: { pos0: string | null; pos1: string | null; created_at: string | null }): string =>
  JSON.stringify([item.pos0, item.pos1 ?? '', item.created_at ?? '']);

/**
 * Surlignages du site, corrections faites sur le site, et échange avec les liseuses. **Toutes** les méthodes exigent `userId` et
 * filtrent dessus. Règle commune : si la liseuse a changé un surlignage depuis ce que l'on savait d'elle, sa version l'emporte.
 */
export class HighlightsRepo {
  constructor(
    private readonly db: Db,
    private readonly maxPerUser = MAX_SITE_HIGHLIGHTS,
  ) {}

  /** `bookId` : `books.id`, comme partout ici. À l'appelant de vérifier que le livre est visible. */
  list(userId: number, bookId?: number): SiteHighlight[] {
    return this.db
      .prepare<[number, number | null, number | null], SiteHighlight>(
        `SELECT * FROM site_highlights WHERE user_id = ? AND (? IS NULL OR book_id = ?) AND deleted_at IS NULL
          ORDER BY book_id, section, fraction, id`,
      )
      .all(userId, bookId ?? null, bookId ?? null);
  }

  find(userId: number, bookId: number, uuid: string): SiteHighlight | undefined {
    return this.db
      .prepare<[number, number, string], SiteHighlight>('SELECT * FROM site_highlights WHERE user_id = ? AND book_id = ? AND uuid = ? AND deleted_at IS NULL')
      .get(userId, bookId, uuid);
  }

  add(userId: number, bookId: number, highlight: NewHighlight, now: number): SiteHighlight {
    const run = this.db.transaction((): SiteHighlight => {
      const { total } = this.db.prepare<[number], { total: number }>('SELECT COUNT(*) AS total FROM site_highlights WHERE user_id = ?').get(userId)!;
      if (total >= this.maxPerUser) throw new HttpError(403, msg('annotations.quota', { max: this.maxPerUser }));
      const uuid = randomUUID();
      this.db
        .prepare(
          `INSERT INTO site_highlights (uuid, user_id, book_id, cfi, pos0, pos1, section, fraction, text, note, color, drawer, chapter, created_at)
           VALUES (@uuid, @userId, @bookId, @cfi, @pos0, @pos1, @section, @fraction, @text, @note, @color, 'lighten', @chapter, @now)`,
        )
        .run({ ...highlight, uuid, userId, bookId, now });
      return this.find(userId, bookId, uuid)!;
    });
    return run.immediate();
  }

  update(userId: number, bookId: number, uuid: string, values: { note?: string | null | undefined; color?: string | undefined }): SiteHighlight | undefined {
    const current = this.find(userId, bookId, uuid);
    if (!current) return undefined;
    this.write(current, { note: values.note === undefined ? current.note : values.note, color: values.color ?? current.color });
    return this.find(userId, bookId, uuid);
  }

  private write(highlight: Pick<SiteHighlight, 'id' | 'color'>, { note, color }: Marking): void {
    this.db
      .prepare('UPDATE site_highlights SET note = ?, color = ?, deleted_at = NULL, revision = revision + 1 WHERE id = ?')
      .run(note, color ?? highlight.color, highlight.id);
  }

  remove(userId: number, bookId: number, uuid: string, now: number): boolean {
    const run = this.db.transaction((): boolean => {
      const current = this.find(userId, bookId, uuid);
      if (!current) return false;
      this.db.prepare('UPDATE site_highlights SET deleted_at = ?, revision = revision + 1 WHERE id = ?').run(now, current.id);
      this.forget(current.id);
      return true;
    });
    return run.immediate();
  }

  /** Efface pour de bon un surlignage supprimé qu'aucune liseuse n'a, ni n'a pu recevoir sans l'avoir encore dit. */
  private forget(id: number): void {
    const gone = this.db
      .prepare<{ id: number }, { id: number }>(
        `SELECT id FROM site_highlights h WHERE id = @id AND deleted_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM site_highlight_copies c WHERE c.highlight_id = h.id AND c.state IN ('added', 'linking', 'conflict'))
            AND NOT EXISTS (SELECT 1 FROM highlight_offers o WHERE o.highlight_id = h.id AND o.action = 'add'
                  AND NOT EXISTS (SELECT 1 FROM site_highlight_copies c WHERE c.highlight_id = h.id AND c.device_id = o.device_id))`,
      )
      .get({ id });
    if (!gone) return;
    this.db.prepare('DELETE FROM annotations WHERE site_id = ?').run(id);
    this.db.prepare('DELETE FROM site_highlights WHERE id = ?').run(id);
  }

  /** Corrections en attente, à appliquer à l'affichage de ce que les liseuses ont envoyé. */
  edits(userId: number, bookId?: number): Map<string, AnnotationEdit> {
    const rows = this.db
      .prepare<[number, number | null, number | null], AnnotationEdit>('SELECT * FROM annotation_edits WHERE user_id = ? AND (? IS NULL OR book_id = ?)')
      .all(userId, bookId ?? null, bookId ?? null);
    return new Map(rows.map((edit) => [HighlightsRepo.keyOf(edit.book_id, edit.device_id, edit), edit]));
  }

  static keyOf(bookId: number, deviceId: string, item: Parameters<typeof editKey>[0]): string {
    return `${bookId}:${deviceId}:${editKey(item)}`;
  }

  /** Corrige ou supprime (`set` à `null`) un surlignage d'une liseuse. `was` : ce qu'elle a. */
  editAnnotation(userId: number, bookId: number, deviceId: string, item: Omit<DeviceHighlight, 'id'>, set: Marking | null): void {
    this.db
      .prepare(
        `INSERT INTO annotation_edits (user_id, book_id, device_id, pos0, pos1, created_at, action, was_note, was_color, note, color)
         VALUES (@userId, @bookId, @deviceId, @pos0, @pos1, @createdAt, @action, @wasNote, @wasColor, @note, @color)
         ON CONFLICT (user_id, book_id, device_id, pos0, pos1, created_at) DO UPDATE
           SET action = excluded.action, note = excluded.note, color = excluded.color, revision = revision + 1,
               -- La liseuse l'a déjà faite sans avoir encore renvoyé le livre : elle a donc ces valeurs-là.
               was_note = CASE applied WHEN 1 THEN note ELSE was_note END, was_color = CASE applied WHEN 1 THEN color ELSE was_color END, applied = 0`,
      )
      .run({
        userId, bookId, deviceId, pos0: item.pos0, pos1: item.pos1 ?? '', createdAt: item.created_at ?? '', action: set ? 'update' : 'delete',
        wasNote: item.note, wasColor: item.color, note: set?.note ?? null, color: set?.color ?? null,
      });
  }

  /** Ce qu'il reste à faire sur cette liseuse, livre par livre. Le contrat dit comment. */
  changesFor(userId: number, deviceId: string): Array<{ files: string[]; changes: object[] }> {
    const run = this.db.transaction(() => {
      const copies = new Map(
        this.db
          .prepare<[number, string], Copy>(
            `SELECT c.highlight_id, c.state, c.note, c.color FROM site_highlight_copies c JOIN site_highlights h ON h.id = c.highlight_id
              WHERE h.user_id = ? AND c.device_id = ?`,
          )
          .all(userId, deviceId)
          .map((copy) => [copy.highlight_id, copy]),
      );
      const highlights = this.db
        .prepare<[number], SiteHighlight>('SELECT * FROM site_highlights WHERE user_id = ? AND pos0 IS NOT NULL AND pos1 IS NOT NULL ORDER BY section, fraction, id')
        .all(userId);
      const edits = this.db.prepare<[number, string], AnnotationEdit>('SELECT * FROM annotation_edits WHERE user_id = ? AND device_id = ? ORDER BY id').all(userId, deviceId);
      const remember = this.db.prepare(
        `INSERT OR IGNORE INTO highlight_offers (user_id, device_id, change, highlight_id, edit_id, action, was_note, was_color, note, color)
         VALUES (@userId, @deviceId, @change, @highlight, @edit, @action, @wasNote, @wasColor, @note, @color)`,
      );
      const offer = (of: { highlight: number } | { edit: number }, revision: number, action: Offer['action'], was: Marking | null, set: Marking | null): string => {
        const highlight = 'highlight' in of ? of.highlight : null;
        const edit = 'edit' in of ? of.edit : null;
        const change = md5String(JSON.stringify([highlight, edit, deviceId, revision, action, was?.note, was?.color]));
        remember.run({
          userId, deviceId, change, highlight, edit, action,
          wasNote: was?.note ?? null, wasColor: was?.color ?? null, note: set?.note ?? null, color: set?.color ?? null,
        });
        offered.push(change);
        return change;
      };

      const offered: string[] = [];
      const books: Array<{ files: string[]; changes: object[] }> = [];
      for (const [bookId, files] of deviceFiles(this.db, userId, deviceId)) {
        const changes: object[] = [];
        for (const item of highlights) {
          if (item.book_id !== bookId) continue;
          const { id, uuid, pos0, pos1, text, note, color, drawer, chapter, revision } = item;
          const copy = copies.get(id);
          const isDeleted = item.deleted_at !== null;
          if (!copy) {
            if (isDeleted) continue;
            const change = offer({ highlight: id }, revision, 'add', null, { note, color });
            changes.push({ change, action: 'add', highlight: uuid, pos0, pos1, text, note, color, drawer, chapter, made_at: item.created_at });
          } else if (copy.state === 'added' && (isDeleted || !same(copy, item))) {
            const [was, set] = [{ note: copy.note, color: copy.color }, isDeleted ? null : { note, color }];
            const action = isDeleted ? 'delete' : 'update';
            changes.push({ change: offer({ highlight: id }, revision, action, was, set), action, highlight: uuid, pos0, pos1, created_at: null, was, ...(set && { set }) });
          }
        }
        for (const edit of edits) {
          if (edit.book_id !== bookId || edit.applied === 1) continue;
          const [was, set] = [wasOf(edit), edit.action === 'delete' ? null : { note: edit.note, color: edit.color }];
          if (set && same(was, set)) continue;
          const change = offer({ edit: edit.id }, edit.revision, edit.action, was, set);
          changes.push({
            change, action: edit.action, highlight: null, pos0: edit.pos0, pos1: edit.pos1 || null, created_at: edit.created_at || null, was, ...(set && { set }),
          });
        }
        if (changes.length > 0) books.push({ files, changes });
      }
      // La liseuse rapporte ce qu'elle a fait avant de demander la suite : ce qui n'est plus dans la liste ne se fera pas.
      this.db
        .prepare('DELETE FROM highlight_offers WHERE user_id = ? AND device_id = ? AND change NOT IN (SELECT value FROM json_each(?))')
        .run(userId, deviceId, JSON.stringify(offered));
      for (const { id, deleted_at: deletedAt } of highlights) if (deletedAt !== null) this.forget(id);
      return books;
    });
    return run.immediate();
  }

  /** Compte rendu d'une liseuse. Un changement inconnu, ou déjà rapporté, est ignoré. */
  report(userId: number, deviceId: string, changes: ReadonlyArray<{ change: string; result: ChangeResult }>): void {
    const run = this.db.transaction((): void => {
      const find = this.db.prepare<[number, string, string], Offer>('SELECT * FROM highlight_offers WHERE user_id = ? AND device_id = ? AND change = ?');
      const done = this.db.prepare('DELETE FROM highlight_offers WHERE user_id = ? AND device_id = ? AND change = ?');
      for (const { change, result } of changes) {
        const offer = find.get(userId, deviceId, change);
        if (!offer) continue;
        if (offer.highlight_id !== null) this.reportHighlight(offer.highlight_id, deviceId, offer, result);
        else if (offer.edit_id !== null) this.reportEdit(offer.edit_id, offer, result);
        done.run(userId, deviceId, change);
        if (offer.highlight_id !== null) this.forget(offer.highlight_id);
      }
    });
    run.immediate();
  }

  private copyOf(id: number, deviceId: string): Copy | undefined {
    return this.db.prepare<[number, string], Copy>('SELECT * FROM site_highlight_copies WHERE highlight_id = ? AND device_id = ?').get(id, deviceId);
  }

  private setCopy(id: number, deviceId: string, state: CopyState, { note, color }: Marking): void {
    this.db.prepare('INSERT OR REPLACE INTO site_highlight_copies (highlight_id, device_id, state, note, color) VALUES (?, ?, ?, ?, ?)').run(id, deviceId, state, note, color);
  }

  private reportHighlight(id: number, deviceId: string, offer: Offer, result: ChangeResult): void {
    const copy = this.copyOf(id, deviceId);
    const nothing = { note: null, color: null };
    if (offer.action === 'add') {
      // Déjà retrouvé dans un envoi de la liseuse : on en sait plus que ce compte rendu.
      if (copy) return;
      if (result === 'applied') this.setCopy(id, deviceId, 'added', offer);
      else if (result === 'exists' || result === 'conflict') this.setCopy(id, deviceId, 'linking', nothing);
      else this.setCopy(id, deviceId, 'refused', nothing);
      return;
    }
    // Ses valeurs sont arrivées entre-temps avec ses surlignages : ce compte rendu est dépassé.
    if (copy?.state !== 'added' || !same(copy, wasOf(offer))) return;
    if (result === 'missing' || result === 'invalid' || (offer.action === 'delete' && result === 'applied')) this.setCopy(id, deviceId, 'removed', nothing);
    else if (result === 'applied') this.setCopy(id, deviceId, 'added', offer);
    else {
      this.setCopy(id, deviceId, 'conflict', copy);
      this.db.prepare('UPDATE site_highlights SET deleted_at = NULL WHERE id = ?').run(id);
    }
  }

  private reportEdit(id: number, offer: Offer, result: ChangeResult): void {
    const edit = this.db.prepare<[number], AnnotationEdit>('SELECT * FROM annotation_edits WHERE id = ?').get(id);
    if (!edit) return;
    if (result !== 'applied') this.db.prepare('DELETE FROM annotation_edits WHERE id = ?').run(id);
    else if (offer.action === edit.action && same(offer, edit)) this.db.prepare('UPDATE annotation_edits SET applied = 1 WHERE id = ?').run(id);
    // Corrigé de nouveau depuis : la suite part de ce que la liseuse a maintenant.
    else this.db.prepare('UPDATE annotation_edits SET was_note = ?, was_color = ? WHERE id = ?').run(offer.note, offer.color, id);
  }

  /**
   * Envoi complet d'un livre par une liseuse : rapproche ses surlignages de ceux du site et des corrections en attente. Retourne,
   * pour chacun, le surlignage du site dont il est la copie. Dans la transaction de l'appelant.
   */
  reconcile(userId: number, deviceId: string, bookId: number, received: readonly DeviceHighlight[]): Array<number | null> {
    const site = this.db.prepare<[number, number], SiteHighlight>('SELECT * FROM site_highlights WHERE user_id = ? AND book_id = ? ORDER BY id').all(userId, bookId);
    const place = (item: { pos0: string | null; pos1: string | null }) => (item.pos0 !== null && item.pos1 !== null ? `${item.pos0}\n${item.pos1}` : null);
    const byUuid = new Map(site.map((item) => [item.uuid, item]));
    const byPlace = new Map(site.map((item) => [place(item), item]));
    const seen = new Set<number>();
    const links = received.map((item) => {
      const at = place(item);
      const found = (item.id !== null ? byUuid.get(item.id) : undefined) ?? (at !== null ? byPlace.get(at) : undefined);
      if (!found || seen.has(found.id)) return null;
      const isNamed = found.uuid === item.id;
      const copy = this.copyOf(found.id, deviceId);
      // Le même passage, surligné sur la liseuse de son côté, alors que celui du site est supprimé : rien à voir.
      if (found.deleted_at !== null && !isNamed && (!copy || copy.state === 'removed' || copy.state === 'refused')) return null;
      seen.add(found.id);
      this.reconcileCopy(found, deviceId, copy, isNamed, item);
      return found.id;
    });
    for (const { id } of site) {
      const copy = seen.has(id) ? undefined : this.copyOf(id, deviceId);
      if (!copy || copy.state === 'removed' || copy.state === 'refused') continue;
      this.setCopy(id, deviceId, 'removed', { note: null, color: null });
      this.forget(id);
    }

    const byKey = new Map(received.map((item) => [editKey(item), item]));
    const drop = this.db.prepare('DELETE FROM annotation_edits WHERE id = ?');
    for (const edit of this.db
      .prepare<[number, number, string], AnnotationEdit>('SELECT * FROM annotation_edits WHERE user_id = ? AND book_id = ? AND device_id = ?')
      .all(userId, bookId, deviceId)) {
      const item = byKey.get(editKey(edit));
      if (!item || edit.applied === 1 || (edit.action === 'update' && same(item, edit) && !same(item, wasOf(edit)))) drop.run(edit.id);
      else if (same(item, wasOf(edit))) continue;
      // Une correction précédente, faite mais pas encore rapportée.
      else if (this.wasOffered('edit_id', edit.id, deviceId, item)) this.db.prepare('UPDATE annotation_edits SET was_note = ?, was_color = ? WHERE id = ?').run(item.note, item.color, edit.id);
      else drop.run(edit.id);
    }
    return links;
  }

  private wasOffered(column: 'edit_id' | 'highlight_id', id: number, deviceId: string, item: Marking): boolean {
    return this.db
      .prepare<[number, string], Offer>(`SELECT * FROM highlight_offers WHERE ${column} = ? AND device_id = ? AND action != 'delete'`)
      .all(id, deviceId)
      .some((offer) => same(offer, item));
  }

  private reconcileCopy(site: SiteHighlight, deviceId: string, copy: Copy | undefined, isNamed: boolean, item: DeviceHighlight): void {
    const onDevice = { note: item.note, color: item.color ?? copy?.color ?? null };
    const known = copy?.state === 'added' ? copy : undefined;
    const isExpected = known ? same(known, onDevice) || this.wasOffered('highlight_id', site.id, deviceId, onDevice) : isNamed && copy?.state !== 'conflict' && this.wasOffered('highlight_id', site.id, deviceId, onDevice);
    this.setCopy(site.id, deviceId, 'added', onDevice);
    if (isExpected) return;
    // Trouvé sur la liseuse sans que le site l'y ait mis : la note du site complète la sienne, si elle n'en a pas.
    const isMeeting = !known && copy?.state !== 'conflict';
    if (isMeeting && site.deleted_at !== null) return;
    const next = { note: isMeeting ? (item.note ?? site.note) : item.note, color: item.color ?? site.color };
    if (site.deleted_at !== null || !same(next, site)) this.write(site, next);
  }

  /**
   * Livres (`books.id`) que cette liseuse n'a plus : ce qu'on y savait est oublié, et ils seront complétés s'ils y reviennent. Les
   * corrections en attente deviennent définitives : ce que la liseuse avait envoyé est désormais figé.
   */
  release(userId: number, deviceId: string, isGone: (bookId: number) => boolean): void {
    for (const edit of this.db.prepare<[number, string], AnnotationEdit>('SELECT * FROM annotation_edits WHERE user_id = ? AND device_id = ?').all(userId, deviceId)) {
      if (!isGone(edit.book_id)) continue;
      const params = { userId, deviceId, pos0: edit.pos0, pos1: edit.pos1, createdAt: edit.created_at, note: edit.note, color: edit.color };
      const where = `pos0 = @pos0 AND COALESCE(pos1, '') = @pos1 AND COALESCE(created_at, '') = @createdAt
        AND source_id IN (SELECT id FROM annotation_sources WHERE user_id = @userId AND device_id = @deviceId AND state IS NULL)`;
      if (edit.action === 'delete') this.db.prepare(`DELETE FROM annotations WHERE ${where}`).run(params);
      else {
        this.db.prepare(`UPDATE annotations SET note = @note, color = @color WHERE ${where} AND (text IS NOT NULL OR @note IS NOT NULL)`).run(params);
      }
      this.db.prepare('DELETE FROM annotation_edits WHERE id = ?').run(edit.id);
    }
    for (const { highlight_id: id, book_id: bookId } of this.db
      .prepare<[number, string], { highlight_id: number; book_id: number }>(
        `SELECT c.highlight_id, h.book_id FROM site_highlight_copies c JOIN site_highlights h ON h.id = c.highlight_id
          WHERE h.user_id = ? AND c.device_id = ? AND c.state NOT IN ('removed', 'refused')`,
      )
      .all(userId, deviceId)) {
      if (!isGone(bookId)) continue;
      this.db.prepare('DELETE FROM site_highlight_copies WHERE highlight_id = ? AND device_id = ?').run(id, deviceId);
      this.db.prepare('DELETE FROM highlight_offers WHERE highlight_id = ? AND device_id = ?').run(id, deviceId);
      // S'il y revient, c'est un autre changement : la liseuse ne fait jamais deux fois le même.
      this.db.prepare('UPDATE site_highlights SET revision = revision + 1 WHERE id = ?').run(id);
      this.forget(id);
    }
  }

  /** Doublons fusionnés : les surlignages du livre écarté passent au livre gardé, où ils se retrouvent par leur texte s'il diffère. */
  move(userId: number, from: number, to: number, sameText: boolean): void {
    this.db
      .prepare(
        `UPDATE site_highlights SET book_id = @to, cfi = CASE @same WHEN 1 THEN cfi END, pos0 = CASE @same WHEN 1 THEN pos0 END,
                pos1 = CASE @same WHEN 1 THEN pos1 END WHERE user_id = @userId AND book_id = @from`,
      )
      .run({ userId, from, to, same: sameText ? 1 : 0 });
    this.db.prepare('UPDATE OR REPLACE annotation_edits SET book_id = ? WHERE user_id = ? AND book_id = ?').run(to, userId, from);
  }
}
