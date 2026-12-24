import { readFileSync } from 'node:fs';

/** Version du serveur, lue dans `server/package.json` ; la même que celle du module KOReader livré avec elle. */
export const SERVER_VERSION = (
  JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }
).version;
