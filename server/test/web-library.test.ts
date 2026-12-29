import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

/** Modules purs de `web/`, chargés par chemin calculé pour que `tsc` côté serveur ne les suive pas. */
const load = (path: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/${path}`, import.meta.url))).href);

/* eslint-disable @typescript-eslint/no-explicit-any */
let selection: any;
let uploads: any;
let layers: any;
let format: any;
let sending: any;

beforeAll(async () => {
  [selection, uploads, layers, format, sending] = await Promise.all(['selection.ts', 'uploads.ts', 'layers.ts', 'format.ts', 'sending.ts'].map(load));
});

const book = (id: number) => ({ id, title: `Livre ${id}` });

describe('sélection multiple', () => {
  it('coche, décoche et garde les livres des autres pages', () => {
    let current = selection.toggleBook(selection.EMPTY_SELECTION, book(1));
    current = selection.togglePage(current, [book(2), book(3)]);
    expect([...current.keys()]).toEqual([1, 2, 3]);
    expect(selection.isPageSelected(current, [book(2), book(3)])).toBe(true);
    current = selection.togglePage(current, [book(2), book(3)]);
    expect([...current.keys()]).toEqual([1]);
    expect(selection.toggleBook(current, book(1)).size).toBe(0);
    expect(selection.isPageSelected(current, [])).toBe(false);
  });

  it('annonce les succès complets et partiels', () => {
    expect(selection.selectionTitle(1)).toBe('1 sélectionné');
    expect(selection.selectionTitle(2)).toBe('2 sélectionnés');
    expect(selection.bulkMessage({ kind: 'sync', enabled: true }, 5, 5)).toBe('5 livres seront envoyés à la liseuse');
    expect(selection.bulkMessage({ kind: 'trash' }, 4, 5)).toBe('4 sur 5 livres mis à la corbeille');
  });

  it('n’envoie que ce qui n’est pas déjà en attente, et n’annule que ce qui l’est', () => {
    const books = [{ ...book(1), sync_enabled: true }, { ...book(2), sync_enabled: false }];
    const concerned = (enabled: boolean) => selection.concernedBooks({ kind: 'sync', enabled, devices: null, known: [] }, selection.toSelection(books).values()).map((item: any) => item.id);
    expect(concerned(true)).toEqual([2]);
    expect(concerned(false)).toEqual([1]);
  });

  it('avec plusieurs liseuses, n’envoie que ce qu’une des liseuses choisies n’attend pas encore', () => {
    const known = [1, 2].map((id) => ({ id, name: 'Liseuse', model: `M${id}` }));
    const target = (id: number, pending: boolean) => ({ id, pending, received_at: null });
    const books = [
      { ...book(1), sync_enabled: true, send_targets: [target(1, true)] },
      { ...book(2), sync_enabled: true, send_targets: [target(1, true), target(2, true)] },
      { ...book(3), sync_enabled: true, send_targets: [] },
      { ...book(4), sync_enabled: false, send_targets: [target(1, false)] },
    ];
    const concerned = (devices: number[] | null) =>
      selection.concernedBooks({ kind: 'sync', enabled: true, devices, known }, selection.toSelection(books).values()).map((item: any) => item.id);
    expect(concerned([1])).toEqual([3, 4]);
    expect(concerned([1, 2])).toEqual([1, 3, 4]);
    expect(concerned(null)).toEqual([1, 3, 4]);
    expect(sending.pendingLabel(books[1], known)).toBe('À envoyer à Liseuse (M1), Liseuse (M2)');
    expect(sending.pendingLabel(books[2], known)).toBe('À envoyer à la liseuse');
  });

  it('date une attente : l’heure le jour même, la date sinon', () => {
    const now = new Date(2026, 11, 28, 18, 0);
    const since = (...at: [number, number, number, number, number]) => format.formatPendingSince(new Date(...at).getTime() / 1000, now).replace(/\s/g, ' ');
    expect(since(2026, 11, 28, 10, 12)).toBe('En attente depuis 10 h 12');
    expect(since(2026, 11, 27, 23, 59)).toBe('En attente depuis le 27/12/2026');
    expect(format.formatPendingSince(null, now)).toBe('En attente');
  });

  it('continue après un échec, dans l’ordre', async () => {
    const seen: number[] = [];
    const result = await selection.runBatch([1, 2, 3], async (id: number) => {
      seen.push(id);
      if (id === 2) throw new Error('refus');
    });
    expect(seen).toEqual([1, 2, 3]);
    expect(result.done).toEqual([1, 3]);
    expect(result.failed.map((failure: any) => failure.item)).toEqual([2]);
    expect(result.aborted).toBe(false);
  });

  it('s’arrête sur une erreur fatale (session expirée)', async () => {
    const seen: number[] = [];
    const result = await selection.runBatch(
      [1, 2, 3],
      async (id: number) => {
        seen.push(id);
        if (id === 2) throw new Error('401');
      },
      { isFatal: () => true },
    );
    expect(seen).toEqual([1, 2]);
    expect(result.aborted).toBe(true);
  });
});

describe('bouton d’envoi à la liseuse', () => {
  it('suit l’état du livre ; un envoi en attente l’emporte', () => {
    const label = (sync_enabled: boolean, on_device: boolean) => sending.SEND_LABELS[sending.sendState({ sync_enabled, on_device })];
    expect(label(false, false)).toBe('device.send');
    expect(label(true, false)).toBe('device.cancel');
    expect(label(true, true)).toBe('device.cancel');
    expect(label(false, true)).toBe('device.resend');
  });
});

describe('ajout de livres', () => {
  it('reconnaît les EPUB et résume le résultat', () => {
    expect(['a.epub', 'B.EPUB', 'c.pdf', 'epub'].map(uploads.isEpubName)).toEqual([true, true, false, false]);
    const items = [
      { id: 1, fileName: 'a.epub', state: { kind: 'done', bookId: 1 } },
      { id: 2, fileName: 'b.epub', state: { kind: 'done', bookId: 2 } },
      { id: 3, fileName: 'c.pdf', state: { kind: 'error', message: 'Refusé', bookId: null } },
    ];
    expect(uploads.uploadSummary(items)).toBe('2 livres ajoutés, 1 fichier refusé');
    expect(uploads.uploadLabel({ kind: 'sending', fraction: 1 })).toBe('Traitement…');
    expect(uploads.uploadFraction({ kind: 'sending', fraction: 0.5 })).toBe(0.5);
  });
});

describe('couches de la bibliothèque', () => {
  it('ignore un état d’historique absent ou malformé', () => {
    for (const state of [null, 'x', {}, { selecting: true }, { depth: 2 }, { panel: 'autre', depth: 1 }]) {
      expect(layers.parseLayers(state)).toEqual(layers.NO_LAYERS);
    }
    expect(layers.parseLayers({ selecting: true, panel: 'filters', depth: 2 })).toEqual({
      selecting: true,
      panel: 'filters',
      depth: 2,
    });
  });
});

describe('mise en forme', () => {
  it('écrit auteurs, série et nombre de livres', () => {
    expect(format.formatAuthors([])).toBe('Auteur inconnu');
    expect(format.formatAuthors([{ name: 'A' }, { name: 'B' }])).toBe('A, B');
    expect(format.formatSeries({ series: 'Cycle', series_index: 0 })).toBe('Cycle · T.0');
    expect(format.formatSeries({ series: null, series_index: 2 })).toBeNull();
    expect([0, 1, 3].map(format.formatBookCount)).toEqual(['0 livre', '1 livre', '3 livres']);
  });
});

describe('partage de plusieurs livres', () => {
  it('ne reprend que ceux qu’il change ; avec des comptes choisis, on ne sait pas d’ici', () => {
    const books = [
      { id: 1, can_share: true, shared: false, shared_with: 0 },
      { id: 2, can_share: true, shared: true, shared_with: 0 },
      { id: 3, can_share: true, shared: true, shared_with: 2 },
      { id: 4, can_share: false, shared: false, shared_with: 0 },
    ];
    const concerned = (share: unknown) => selection.concernedBooks({ kind: 'share', share }, books).map(({ id }: { id: number }) => id);
    expect([concerned('all'), concerned([]), concerned([7])]).toEqual([[1, 3], [2, 3], [1, 2, 3]]);
    expect(selection.bulkMessage({ kind: 'share', share: [7] }, 2, 2)).toBe('2 livres partagés avec les comptes choisis');
  });
});
