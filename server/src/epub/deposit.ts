import { formatFromName } from '../formats.js';
import { removeQuiet } from '../lib/atomic.js';
import { HttpError } from '../lib/errors.js';
import { AlreadyInLibraryError, RemovedBookError } from '../repos/books.js';
import type { ProgressRepo } from '../repos/progress.js';
import { ingestBook } from './ingest.js';
import type { EpubContext } from './types.js';

export interface DepositDeps {
  epub: EpubContext;
  progress: ProgressRepo;
}

export interface DepositInput {
  ownerId: number;
  /** Fichier à importer, supprimé à la fin quelle que soit l'issue. */
  path: string;
  /** Nom du livre, en `.epub` ou `.cbz` ; il donne le titre d'un livre qui n'en a pas. */
  name: string;
}

/** `present` : le compte l'a déjà, corbeille comprise. `removed` : il l'a supprimé définitivement. */
export type Deposit = { status: 'added' | 'present'; id: number } | { status: 'removed' };

/**
 * Livre déposé par un fournisseur, module ou programme externe : même import que le web, mais un livre que le compte a
 * supprimé ne revient pas. Lève une `HttpError` si le fichier est refusé (413, 415 ou 422).
 */
export async function depositBook({ epub, progress }: DepositDeps, { ownerId, path, name }: DepositInput): Promise<Deposit> {
  if (formatFromName(name) === null) {
    await removeQuiet(path);
    throw new HttpError(415, 'upload.unsupported');
  }
  try {
    const { id } = await ingestBook(epub, { ownerId, uploadPath: path, originalName: name, fromDevice: true });
    // La liseuse a pu envoyer une progression pour ce fichier avant qu'il soit ajouté.
    progress.alignStatuses(ownerId, [id]);
    return { status: 'added', id };
  } catch (error) {
    if (error instanceof AlreadyInLibraryError) return { status: 'present', id: error.entryId };
    if (error instanceof RemovedBookError) {
      return error.trashedId === null ? { status: 'removed' } : { status: 'present', id: error.trashedId };
    }
    // Archive RAR nommée « .cbz » : l'extension est bonne, c'est le contenu qui ne l'est pas.
    if (error instanceof HttpError && error.status === 415) throw new HttpError(422, error.text, error.details);
    throw error;
  }
}
