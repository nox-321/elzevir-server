import fs, { renameSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

/**
 * Marque la bibliothèque, ou corrige un livre, et tue ce processus (SIGKILL) juste avant l'étape voulue :
 * `mark-crash.ts <dossier> <étape> [<compte> <livre> <fiche>]`. Une étape est un appel qui écrit, dans un fichier ou dans la base.
 * `lot <compte> {ids, changes}` : corrige plusieurs livres.
 * S'il n'y en a pas autant, le travail va au bout et le processus se termine normalement.
 */
const [dataDir = '', stop, owner, id, patch = '{}'] = process.argv.slice(2);
const target = Number(stop);
let step = 0;
const reach = (): void => {
  step += 1;
  if (step !== target) return;
  process.kill(process.pid, 'SIGKILL');
  for (;;); // Le signal n'est pas toujours immédiat : rien ne doit suivre.
};

const real = renameSync;
fs.renameSync = (...args) => {
  reach();
  real(...args);
  reach();
};
syncBuiltinESMExports();
const probe = await open(import.meta.filename, 'r');
const files = Object.getPrototypeOf(probe) as Record<string, (...args: unknown[]) => Promise<unknown>>;
await probe.close();
for (const name of ['write', 'truncate', 'sync']) {
  const method = files[name]!;
  files[name] = function (this: unknown, ...args: unknown[]) {
    reach();
    return method.apply(this, args);
  };
}

const { openDatabase } = await import('../../src/db.js');
const { BooksRepo } = await import('../../src/repos/books.js');
const { MarkingRepo } = await import('../../src/repos/marking.js');
const { LibraryMarking } = await import('../../src/library/marking.js');
const { editBook } = await import('../../src/epub/edit.js');

const repo = BooksRepo.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
for (const name of ['beginEpubWrite', 'endEpubWrite', 'beginCbzWrite', 'endCbzWrite', 'markFile', 'updateWithNewHash']) {
  const method = repo[name]!;
  repo[name] = function (this: unknown, ...args: unknown[]) {
    reach();
    const result = method.apply(this, args);
    reach();
    return result;
  };
}

const db = openDatabase(path.join(dataDir, 'elzevir.db'));
const folder = (name: string): string => path.join(dataDir, name);
const epub = { tmpDir: folder('tmp'), booksDir: folder('books'), coversDir: folder('covers'), books: new BooksRepo(db) };
if (owner === 'lot') {
  const { BulkEditsRepo } = await import('../../src/repos/bulk-edits.js');
  const { BulkEditor } = await import('../../src/library/bulk-edit.js');
  const { ids, changes } = JSON.parse(patch) as { ids: number[]; changes: object };
  const editor = new BulkEditor({ epub, repo: new BulkEditsRepo(db), isBackupRunning: () => false, freeBytes: async () => Infinity });
  editor.start(Number(id), ids, changes);
  while (editor.overview(Number(id))?.state === 'running') await new Promise((resolve) => setTimeout(resolve, 5));
} else if (owner === undefined) {
  const marking = new LibraryMarking({ epub, repo: new MarkingRepo(db), isBackupRunning: () => false, freeBytes: async () => Infinity });
  marking.start();
  while (marking.overview(1).run?.state === 'running') await new Promise((resolve) => setTimeout(resolve, 5));
} else {
  await editBook(epub, Number(owner), Number(id), JSON.parse(patch) as object);
}
