// Module d'exemple pour Elzevir : dépose dans la bibliothèque les EPUB et CBZ d'un dossier du serveur.
//
// Les fichiers du dossier ne sont jamais modifiés, déplacés ni supprimés : le module en donne une copie à
// `ctx.addBook`, qui supprime ce qu'on lui donne. Il retient dans `ctx.dataDir` ceux qu'il a déjà traités.

import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const PERIOD_MINUTES = 5;
/** Un fichier modifié il y a moins longtemps est peut-être encore en cours de copie. */
const SETTLE_MS = 60_000;

const BOOK = /\.(epub|cbz)$/i;

/** Change dès que le fichier change : un fichier corrigé est proposé de nouveau. */
const fingerprint = ({ size, mtimeMs }) => `${size}:${Math.round(mtimeMs)}`;

async function readDone(file) {
  try {
    return new Map(Object.entries(JSON.parse(await readFile(file, 'utf8'))));
  } catch (error) {
    // Absent la première fois ; illisible, il est refait : un livre déjà présent n'est pas ajouté en double.
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return new Map();
    throw error;
  }
}

async function writeDone(file, done) {
  await writeFile(`${file}.part`, JSON.stringify(Object.fromEntries(done)));
  await rename(`${file}.part`, file);
}

/** Livres du dossier et de ses sous-dossiers ; ni fichiers cachés, ni liens. */
async function listBooks(folder) {
  const books = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) books.push(...(await listBooks(file)));
    else if (entry.isFile() && BOOK.test(entry.name)) books.push(file);
  }
  return books.sort();
}

let stopping = false;

async function importFolder(ctx, folder, doneFile) {
  const done = await readDone(doneFile);
  const books = await listBooks(folder);
  let failures = 0;

  for (const source of books) {
    if (stopping) return;
    const name = path.relative(folder, source);
    const copy = path.join(ctx.tmpDir, `${randomUUID()}${path.extname(source)}`);
    try {
      const before = await stat(source);
      const mark = fingerprint(before);
      if (done.get(name) === mark || Date.now() - before.mtimeMs < SETTLE_MS) continue;

      await copyFile(source, copy, constants.COPYFILE_EXCL);
      if (fingerprint(await stat(source)) !== mark) continue; // Modifié pendant la copie : la prochaine fois.

      try {
        const { status } = await ctx.addBook({ path: copy, name: path.basename(source) });
        if (status === 'added') ctx.log(`Ajouté : ${name}`);
        else if (status === 'removed') ctx.log(`Ignoré, supprimé de la bibliothèque : ${name}`);
      } catch (error) {
        // 413, 415, 422 : le fichier lui-même est refusé. Inutile d'insister tant qu'il ne change pas.
        if (![413, 415, 422].includes(error.status)) throw error;
        ctx.log(`Refusé : ${name} : ${error.message}`);
      }
      done.set(name, mark);
      await writeDone(doneFile, done);
    } catch (error) {
      // Les autres livres ne doivent pas en pâtir ; celui-ci sera réessayé.
      if (stopping) return;
      failures += 1;
      ctx.log(`Échec : ${name} : ${error.message}`);
    } finally {
      await rm(copy, { force: true });
    }
  }

  // Oublie les fichiers disparus.
  const present = new Set(books.map((source) => path.relative(folder, source)));
  const gone = [...done.keys()].filter((name) => !present.has(name));
  for (const name of gone) done.delete(name);
  if (gone.length > 0) await writeDone(doneFile, done);

  if (failures > 0) throw new Error(`${failures} livre(s) à réessayer.`);
}

export default {
  async start(ctx) {
    stopping = false;
    const folder = ctx.settings.path;
    if (!path.isAbsolute(folder)) throw new Error(`Chemin absolu attendu : ${folder}`);
    if (!(await stat(folder)).isDirectory()) throw new Error(`Ce n'est pas un dossier : ${folder}`);
    const doneFile = path.join(ctx.dataDir, 'done.json');
    ctx.every(PERIOD_MINUTES, () => importFolder(ctx, folder, doneFile));
  },

  async stop() {
    stopping = true;
  },
};
