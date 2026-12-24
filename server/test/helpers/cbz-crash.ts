import { open } from 'node:fs/promises';
import path from 'node:path';
import { openDatabase } from '../../src/db.js';
import { editBook, type BookPatch } from '../../src/epub/edit.js';
import { BooksRepo } from '../../src/repos/books.js';

/**
 * Corrige un livre, et tue ce processus (SIGKILL) à l'étape voulue : `cbz-crash.ts <dossier> <compte> <livre> <fiche> <étape>`.
 * Une étape est un appel qui écrit, dans le fichier ou dans la base ; `3` tue avant la troisième, `3.5` au milieu si c'est une
 * écriture. S'il n'y en a pas autant, la correction va au bout et le processus se termine normalement.
 */
const [dataDir = '', owner, id, patch = '{}', stop] = process.argv.slice(2);
const target = Number(stop);
let step = 0;

const die = (): never => {
  process.kill(process.pid, 'SIGKILL');
  for (;;); // Le signal n'est pas toujours immédiat : rien ne doit suivre.
};

/** Tue avant l'appel ; rend vrai s'il faut tuer au milieu. */
function reach(): boolean {
  step += 1;
  if (step === target) die();
  return step + 0.5 === target;
}

const probe = await open(import.meta.filename, 'r');
const files = Object.getPrototypeOf(probe) as Record<string, (...args: unknown[]) => Promise<unknown>>;
await probe.close();
for (const name of ['write', 'truncate', 'sync']) {
  const real = files[name]!;
  files[name] = async function (this: unknown, ...args: unknown[]) {
    if (reach() && name === 'write') {
      const [data, offset, length, position] = args as [Buffer, number, number, number];
      await real.call(this, data, offset, Math.floor(length / 2), position);
      die();
    }
    return real.apply(this, args);
  };
}
const repo = BooksRepo.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
for (const name of ['beginCbzWrite', 'endCbzWrite']) {
  const real = repo[name]!;
  repo[name] = function (this: unknown, ...args: unknown[]) {
    reach();
    return real.apply(this, args);
  };
}
// Après l'enregistrement de la nouvelle empreinte.
const update = repo['updateWithNewHash']!;
repo['updateWithNewHash'] = function (this: unknown, ...args: unknown[]) {
  const result = update.apply(this, args);
  reach();
  return result;
};

const books = new BooksRepo(openDatabase(path.join(dataDir, 'elzevir.db')));
const folder = (name: string): string => path.join(dataDir, name);
const context = { tmpDir: folder('tmp'), booksDir: folder('books'), coversDir: folder('covers'), books };
await editBook(context, Number(owner), Number(id), JSON.parse(patch) as BookPatch);
