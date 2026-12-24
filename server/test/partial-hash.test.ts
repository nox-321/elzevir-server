import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partialMd5File } from '../src/epub/hash.js';

/** Positions de `util.partialMD5` (KOReader), recopiées à la main : le test ne dépend pas de la constante testée. */
const OFFSETS = [0, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304];

function expectedPartialMd5(content: Buffer): string {
  const hash = createHash('md5');
  for (const offset of OFFSETS) {
    if (offset >= content.length) break;
    hash.update(content.subarray(offset, offset + 1024));
  }
  return hash.digest('hex');
}

describe('partialMd5File', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'elzevir-hash-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function hashOf(content: Buffer): Promise<string> {
    const file = path.join(dir, `f-${content.length}-${randomBytes(4).toString('hex')}`);
    writeFileSync(file, content);
    return partialMd5File(file);
  }

  it.each([0, 1, 1023, 1024, 1025, 4096, 4097, 5000, 70_000, 300_000, 1_100_000])(
    'taille %i octets',
    async (size) => {
      const content = randomBytes(size);
      expect(await hashOf(content)).toBe(expectedPartialMd5(content));
    },
  );

  it('ignore les octets situés entre deux échantillons et voit ceux d’un échantillon', async () => {
    const content = Buffer.alloc(20_000, 1);
    const reference = await hashOf(content);

    const outside = Buffer.from(content);
    outside[3000] = 2; // entre 2 048 et 4 096
    expect(await hashOf(outside)).toBe(reference);

    const inside = Buffer.from(content);
    inside[4096] = 2;
    expect(await hashOf(inside)).not.toBe(reference);
  });
});
