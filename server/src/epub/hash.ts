import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';

/** MD5 des octets d'un fichier, lu en flux (ETag OPDS, détection de doublons, alias). */
export async function md5File(filePath: string): Promise<string> {
  const hash = createHash('md5');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export const PARTIAL_MD5_SAMPLE_BYTES = 1024;

/**
 * Positions lues par `util.partialMD5` de KOReader (`lshift(1024, 2*i)` pour i de -1 à 10).
 * La première vaut 0 : LuaJIT évalue `lshift(1024, -2)` à 0.
 */
export const PARTIAL_MD5_OFFSETS: readonly number[] = [
  0, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864, 268435456, 1073741824,
];

/**
 * MD5 partiel de KOReader (méthode de correspondance « Binary », celle par défaut) : au plus 12 échantillons de
 * 1 024 octets, arrêt à la première position située au-delà de la fin du fichier. C'est l'identifiant kosync.
 */
export async function partialMd5File(filePath: string): Promise<string> {
  const handle = await open(filePath, 'r');
  try {
    return await partialMd5Handle(handle);
  } finally {
    await handle.close();
  }
}

/** Comme `partialMd5File`, pour un fichier déjà ouvert. */
export async function partialMd5Handle(handle: FileHandle): Promise<string> {
  const hash = createHash('md5');
  const { size } = await handle.stat();
  const buffer = Buffer.alloc(PARTIAL_MD5_SAMPLE_BYTES);
  for (const offset of PARTIAL_MD5_OFFSETS) {
    if (offset >= size) break;
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, offset + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    hash.update(buffer.subarray(0, filled));
  }
  return hash.digest('hex');
}

export function md5String(value: string): string {
  return createHash('md5').update(value, 'utf8').digest('hex');
}
