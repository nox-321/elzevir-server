/** Texte ramené à une forme comparable : accents et casse ignorés. Fonction SQL `fold`, voir `openDatabase`. */
export const foldText = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .toLowerCase();
