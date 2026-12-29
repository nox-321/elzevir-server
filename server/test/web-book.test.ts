import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

/** Modules purs de `web/` (fiche et édition), chargés par chemin calculé pour que `tsc` ne les suive pas. */
const load = (path: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/${path}`, import.meta.url))).href);

/* eslint-disable @typescript-eslint/no-explicit-any */
let form: any;
let format: any;
let routes: any;
let layers: any;

beforeAll(async () => {
  [form, format, routes, layers] = await Promise.all(['bookForm.ts', 'format.ts', 'routes.ts', 'layers.ts'].map(load));
});

const BOOK = {
  title: 'Titre',
  authors: [{ name: 'Ursula K. Le Guin', file_as: 'Le Guin, Ursula K.' }],
  series: 'Terremer',
  series_index: 2.5,
  language: 'fr',
  isbn: null,
  publisher: null,
  published_date: null,
  description: null,
  tags: ['Fantastique'],
};

describe('formulaire de la fiche', () => {
  it('fait l’aller-retour sans rien perdre', () => {
    expect(form.parseBookForm(form.toBookForm(BOOK))).toEqual({ patch: BOOK });
  });

  it('accepte la virgule, ignore les auteurs sans nom et efface les champs vides', () => {
    const draft = { ...form.toBookForm(BOOK), seriesIndex: '3,5', language: '  ', authors: [{ name: ' ', file_as: 'x' }, { name: 'A', file_as: '' }] };
    expect(form.parseBookForm(draft).patch).toMatchObject({ series_index: 3.5, language: null, authors: [{ name: 'A' }] });
    expect(form.parseBookForm({ ...draft, series: '' }).patch).toMatchObject({ series: null, series_index: null });
  });

  it('désigne le premier champ à corriger', () => {
    expect(form.parseBookForm({ ...form.toBookForm(BOOK), title: '  ' }).field).toBe('title');
    for (const seriesIndex of ['-1', 'deux']) {
      expect(form.parseBookForm({ ...form.toBookForm(BOOK), seriesIndex }).field).toBe('seriesIndex');
    }
  });
});

describe('mise en forme de la fiche', () => {
  it('écrit la taille et la langue', () => {
    expect(format.formatFileSize(512)).toBe('512 o');
    expect(format.formatFileSize(1536)).toBe('1,5 Ko');
    expect(format.formatFileSize(2 * 1024 * 1024)).toBe('2 Mo');
    expect(format.formatLanguage('fr')).toBe('Français');
    expect(format.formatLanguage('pas un code')).toBe('pas un code');
  });

  it('situe un moment passé', () => {
    const now = new Date(2026, 11, 23, 18, 0);
    const at = (...parts: [number, number, number]) => new Date(...parts, 14, 5).getTime() / 1000;
    expect(format.formatMoment(at(2026, 11, 23), now)).toBe('aujourd’hui à 14\u00a0h\u00a005');
    expect(format.formatMoment(at(2026, 11, 22), now)).toBe('hier à 14\u00a0h\u00a005');
    expect(format.formatMoment(at(2026, 0, 2), now)).toBe('le 02/01 à 14\u00a0h\u00a005');
    expect(format.formatMoment(at(2025, 0, 2), now)).toContain('2025');
  });
});

describe('adresses de la fiche', () => {
  it('reconnaît la modification', () => {
    expect(routes.parseRoute('/books/12/edit', '')).toEqual({ kind: 'edit', bookId: 12 });
    expect(routes.parseRoute(routes.bookPath(12), '')).toEqual({ kind: 'book', bookId: 12 });
    expect(routes.editPath(12)).toBe('/books/12/edit');
    expect(routes.parseRoute('/books/0/edit', '').kind).toBe('library');
  });

  it('distingue la navigation interne d’un accès direct', () => {
    expect(layers.isInApp(layers.IN_APP_STATE)).toBe(true);
    expect(layers.isInApp(null)).toBe(false);
    expect(layers.parseLayers(layers.IN_APP_STATE)).toEqual(layers.NO_LAYERS);
  });
});

describe('statut dans la grille', () => {
  it('n’ajoute le pourcentage qu’à un livre en cours', () => {
    const progress = { percentage: 0.615 };
    expect(format.formatStatus('reading', progress)).toBe('En cours · 62\u00a0%');
    expect(format.formatStatus('reading', null)).toBe('En cours');
    expect(['to_read', 'read', 'archived'].map((status) => format.formatStatus(status, progress))).toEqual(['À lire', 'Lu', 'Archivé']);
  });
});

describe('étiquettes saisies', () => {
  it('se séparent d’une virgule, d’un point-virgule ou d’une fin de ligne, sans doublon', async () => {
    const { addTags } = await load('tags.ts');
    expect(addTags(['Mer'], ' mér ; Désert\nRoman,, roman ')).toEqual(['Mer', 'Désert', 'Roman']);
    expect(addTags([], 'x'.repeat(120))[0]).toHaveLength(100);
  });
});

describe('règle d’une étagère', () => {
  it('se lit d’un coup d’œil', () => {
    expect(format.formatShelfRule({ tags: ['Mer', 'Océan'], language: 'fr', rating: 4 })).toBe('Automatique : Mer ou Océan, Français, 4 étoiles et plus');
  });
});
