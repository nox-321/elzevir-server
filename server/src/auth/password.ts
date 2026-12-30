import { randomInt } from 'node:crypto';
import argon2 from 'argon2';
import { REFERENCE_LANGUAGE } from '../i18n/languages.js';
import { msg, type LocalizedText } from '../i18n/text.js';
import { COMMON_PASSWORDS } from './common-passwords.js';

export const MIN_PASSWORD_LENGTH = 12;

/** Calculs argon2 simultanés : chacun prend 64 Mo et un des quatre fils de Node, dont les fichiers ont aussi besoin. */
export const MAX_PARALLEL_HASHES = 2;

let running = 0;
const queue: (() => void)[] = [];

async function inTurn<Result>(compute: () => Promise<Result>): Promise<Result> {
  if (running < MAX_PARALLEL_HASHES) running += 1;
  else await new Promise<void>((resolve) => queue.push(resolve)); // reçoit la place de celui qui finit
  try {
    return await compute();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running -= 1;
  }
}

/** Hash argon2id (web). */
export function hashPassword(password: string): Promise<string> {
  return inTurn(() => argon2.hash(password, { type: argon2.argon2id }));
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await inTurn(() => argon2.verify(hash, password));
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | null = null;

/** Dépense le même temps de calcul qu'une vérification réelle (identifiant inconnu : pas d'énumération par le temps de réponse). */
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('elzevir-dummy-password');
  await verifyPassword(await dummyHash, password);
}

/** Raison pour laquelle le mot de passe est refusé, `null` s'il convient. */
export function findPasswordWeakness(password: string): LocalizedText | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return msg('password.tooShort', { min: MIN_PASSWORD_LENGTH });
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    return msg('password.tooCommon');
  }
  if (new Set(password).size < 4) {
    return msg('password.tooRepetitive');
  }
  return null;
}

/** Sans caractères qui se confondent (0/o, 1/i/l) : le mot de passe est recopié à la main. */
const TEMPORARY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Mot de passe donné par un administrateur, à changer à la première connexion (environ 79 bits). Ne jamais le journaliser. */
export function generateTemporaryPassword(): string {
  const group = (): string => Array.from({ length: 4 }, () => TEMPORARY_ALPHABET[randomInt(TEMPORARY_ALPHABET.length)]).join('');
  const password = Array.from({ length: 4 }, group).join('-');
  return findPasswordWeakness(password) ? generateTemporaryPassword() : password;
}

/** Même contrôle, en français : démarrage du serveur et ligne de commande. */
export function validatePasswordStrength(password: string): string | null {
  return findPasswordWeakness(password)?.(REFERENCE_LANGUAGE) ?? null;
}
