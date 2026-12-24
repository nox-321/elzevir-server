import { describe, expect, it } from 'vitest';
import {
  computeSortTitle,
  htmlToText,
  normalizeIsbn,
  normalizeLanguage,
  normalizeTitle,
  parseSeries,
  planNormalization,
  romanToInt,
  splitAuthorList,
  splitAuthorName,
} from '../src/epub/normalize.js';
import { buildFileBaseName } from '../src/lib/slug.js';
import type { OpfMetadata } from '../src/epub/types.js';

describe('parseSeries', () => {
  it('détecte « Dune - Tome 3 Les Enfants de Dune »', () => {
    expect(parseSeries('Dune - Tome 3 Les Enfants de Dune')).toEqual({
      series: 'Dune',
      seriesIndex: 3,
      cleanTitle: 'Les Enfants de Dune',
    });
  });

  it.each([
    ['Astérix T.3 La Serpe d\'or', 'Astérix', 3, "La Serpe d'or"],
    ['Fondation T3', 'Fondation', 3, 'Fondation'],
    ['Harry Potter, Tome 1 : Harry Potter à l\'école des sorciers', 'Harry Potter', 1, "Harry Potter à l'école des sorciers"],
    ['Les Annales du Disque-Monde Livre 12 Le Faucheur', 'Les Annales du Disque-Monde', 12, 'Le Faucheur'],
    ['Millénium #2 La Fille qui rêvait', 'Millénium', 2, 'La Fille qui rêvait'],
    ['Les Misérables - Tome III : Marius', 'Les Misérables', 3, 'Marius'],
    ['One Piece Vol. 7', 'One Piece', 7, 'One Piece'],
    ['Les Rois maudits - Tome IV', 'Les Rois maudits', 4, 'Les Rois maudits'],
  ])('détecte « %s »', (input, series, index, clean) => {
    expect(parseSeries(input)).toEqual({ series, seriesIndex: index, cleanTitle: clean });
  });

  it('ne touche pas aux titres sans numéro de tome', () => {
    for (const title of ['Madame Bovary', 'Fahrenheit 451', 'Tome de la nuit', 'Le Livre des Têtes', 'Mix']) {
      expect(parseSeries(title)).toEqual({ series: null, seriesIndex: null, cleanTitle: title });
    }
  });
});

describe('normalizeTitle', () => {
  it('convertit les MAJUSCULES en casse de phrase', () => {
    expect(normalizeTitle('LA HORDE DU CONTREVENT')).toBe('La horde du contrevent');
  });

  it('conserve les chiffres romains en majuscules', () => {
    expect(normalizeTitle('LOUIS XIV ET SON SIÈCLE')).toBe('Louis XIV et son siècle');
    expect(normalizeTitle('HENRI IV')).toBe('Henri IV');
    expect(normalizeTitle('LES MISÉRABLES TOME II')).toBe('Les misérables tome II');
  });

  it('retire les parasites', () => {
    expect(normalizeTitle('Madame Bovary (French Edition)')).toBe('Madame Bovary');
    expect(normalizeTitle('Le Comte de Monte-Cristo [EPUB]')).toBe('Le Comte de Monte-Cristo');
    expect(normalizeTitle('Candide - édition française')).toBe('Candide');
    expect(normalizeTitle('Germinal VF')).toBe('Germinal');
    expect(normalizeTitle('Le Petit Prince (Illustré)')).toBe('Le Petit Prince');
  });

  it('unifie guillemets, tirets et points de suspension, compacte les espaces, normalise en NFC', () => {
    expect(normalizeTitle('L’Étranger')).toBe("L'Étranger");
    expect(normalizeTitle('Un “titre” – avec   tiret… fin')).toBe('Un "titre" - avec tiret... fin');
    expect(normalizeTitle('Cafe\u0301 noir')).toBe('Café noir');
  });

  it('laisse intacts les titres déjà corrects', () => {
    expect(normalizeTitle('Les Enfants de Dune')).toBe('Les Enfants de Dune');
  });
});

describe('splitAuthorName', () => {
  it('« Frank Herbert » → « Herbert, Frank »', () => {
    expect(splitAuthorName('Frank Herbert')).toEqual({ name: 'Frank Herbert', file_as: 'Herbert, Frank' });
  });

  it('accepte « Nom, Prénom » en entrée', () => {
    expect(splitAuthorName('Herbert, Frank')).toEqual({ name: 'Frank Herbert', file_as: 'Herbert, Frank' });
  });

  it('gère les particules et noms composés', () => {
    expect(splitAuthorName('Ursula K. Le Guin').file_as).toBe('Le Guin, Ursula K.');
    expect(splitAuthorName('Antoine de Saint-Exupéry').file_as).toBe('Saint-Exupéry, Antoine de');
    expect(splitAuthorName('Jean de La Fontaine').file_as).toBe('La Fontaine, Jean de');
  });

  it('corrige les noms en majuscules et conserve un nom unique', () => {
    expect(splitAuthorName('FRANK HERBERT')).toEqual({ name: 'Frank Herbert', file_as: 'Herbert, Frank' });
    expect(splitAuthorName('Voltaire')).toEqual({ name: 'Voltaire', file_as: 'Voltaire' });
  });

  it('réutilise un file-as existant exploitable', () => {
    expect(splitAuthorName('Mary Shelley', 'Shelley, Mary Wollstonecraft').file_as).toBe('Shelley, Mary Wollstonecraft');
  });

  it('sépare plusieurs auteurs', () => {
    expect(splitAuthorList('Pierre Boileau & Thomas Narcejac; Autre Auteur')).toEqual([
      'Pierre Boileau',
      'Thomas Narcejac',
      'Autre Auteur',
    ]);
  });
});

describe('computeSortTitle', () => {
  it("retire l'article initial", () => {
    expect(computeSortTitle("L'Étranger")).toBe("Étranger, L'");
    expect(computeSortTitle('Les Enfants de Dune')).toBe('Enfants de Dune, Les');
    expect(computeSortTitle('Le Petit Prince')).toBe('Petit Prince, Le');
    expect(computeSortTitle('Une saison en enfer')).toBe('Saison en enfer, Une');
    expect(computeSortTitle('Des souris et des hommes')).toBe('Souris et des hommes, Des');
    expect(computeSortTitle('The Hobbit', 'en')).toBe('Hobbit, The');
    expect(computeSortTitle('A Game of Thrones', 'en')).toBe('Game of Thrones, A');
  });

  it('ne retire pas « A » ni « The » dans un livre français', () => {
    expect(computeSortTitle('A la recherche du temps perdu', 'fr')).toBe('A la recherche du temps perdu');
  });

  it('laisse un titre sans article et applique NFC', () => {
    expect(computeSortTitle('Dune')).toBe('Dune');
    expect(computeSortTitle('E\u0301lise')).toBe('Élise');
  });
});

describe('ISBN, langue, HTML', () => {
  it('nettoie et valide les ISBN', () => {
    expect(normalizeIsbn('urn:isbn:978-0-306-40615-7')).toBe('9780306406157');
    expect(normalizeIsbn('ISBN 0-306-40615-2')).toBe('0306406152');
    expect(normalizeIsbn('9780306406158')).toBeNull();
    expect(normalizeIsbn('urn:uuid:1234')).toBeNull();
  });

  it('normalise les codes de langue', () => {
    expect(normalizeLanguage('fra')).toBe('fr');
    expect(normalizeLanguage('FR')).toBe('fr');
    expect(normalizeLanguage('fr_fr')).toBe('fr-FR');
    expect(normalizeLanguage('français')).toBeNull();
  });

  it('convertit les descriptions HTML en texte', () => {
    expect(htmlToText('<p>Un &amp; deux</p><p>Trois<br/>quatre</p>')).toBe('Un & deux\n\nTrois\nquatre');
    expect(htmlToText('Texte simple')).toBe('Texte simple');
  });

  it('convertit les chiffres romains', () => {
    expect(romanToInt('XIV')).toBe(14);
    expect(romanToInt('IIII')).toBeNull();
  });
});

describe('planNormalization', () => {
  const base: OpfMetadata = {
    title: 'DUNE - TOME 3 LES ENFANTS DE DUNE (French Edition)',
    creators: [{ name: 'FRANK HERBERT', fileAs: null, role: 'aut' }],
    language: 'fra',
    isbn: '9780306406157',
    publisher: null,
    date: null,
    description: null,
    series: null,
    coverHref: null,
  };

  it('ajoute la série détectée dans le titre', () => {
    const { book, edits } = planNormalization(base, 'fichier');
    expect(book.title).toBe('Les enfants de dune');
    expect(book.series).toBe('Dune');
    expect(book.seriesIndex).toBe(3);
    expect(book.authors).toEqual([{ name: 'Frank Herbert', file_as: 'Herbert, Frank' }]);
    expect(book.language).toBe('fr');
    expect(book.sortTitle).toBe('Enfants de dune, Les');
    expect(edits.series).toEqual({ name: 'Dune', index: 3 });
  });

  it("n'écrase jamais une série déjà présente dans l'OPF", () => {
    const { book, edits } = planNormalization({ ...base, series: { name: 'Cycle de Dune', index: 7 } }, 'fichier');
    expect(book.series).toBe('Cycle de Dune');
    expect(book.seriesIndex).toBe(7);
    expect(edits.series).toBeUndefined();
  });

  it('utilise le nom du fichier si le titre est absent', () => {
    expect(planNormalization({ ...base, title: null }, 'mon livre').book.title).toBe('mon livre');
  });
});

describe('buildFileBaseName', () => {
  it('construit « Nom, Prénom - Série 01 - Titre »', () => {
    expect(
      buildFileBaseName({ firstAuthorFileAs: 'Herbert, Frank', series: 'Dune', seriesIndex: 3, title: 'Les Enfants de Dune' }),
    ).toBe('Herbert, Frank - Dune 03 - Les Enfants de Dune');
  });

  it('translittère et retire les caractères interdits', () => {
    expect(buildFileBaseName({ firstAuthorFileAs: 'Camus, Albert', series: null, seriesIndex: null, title: 'L\'Étranger: œuvre/“1”?' })).toBe(
      "Camus, Albert - L'Etranger oeuvre 1",
    );
  });

  it('gère auteur absent et tome décimal', () => {
    expect(buildFileBaseName({ firstAuthorFileAs: null, series: 'S', seriesIndex: 1.5, title: 'T' })).toBe('Inconnu - S 01.5 - T');
  });
});
