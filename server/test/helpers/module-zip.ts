import { ZipFile } from 'yazl';

export type Entries = Array<[name: string, content: string | Buffer, mode?: number]>;

export function zip(entries: Entries): Promise<Buffer> {
  const archive = new ZipFile();
  for (const [name, content, mode] of entries) archive.addBuffer(Buffer.from(content), name, mode === undefined ? {} : { mode });
  archive.end();
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    archive.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    archive.outputStream.on('error', reject);
  });
}

export const manifest = (change: Record<string, unknown> = {}) =>
  JSON.stringify({ id: 'essai', name: 'Essai', version: '1.0.0', api: 1, type: 'book-provider', ...change });

export const moduleZip = (code: string, change: Record<string, unknown> = {}, extra: Entries = []) =>
  zip([['elzevir-module.json', manifest(change)], ['index.js', code], ...extra]);

/** Module qui ne fait rien. */
export const IDLE = 'export default { start() {} };';
