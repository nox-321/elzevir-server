import { ConfigError, type Config } from './config.js';
import { randomSyncKeyMd5 } from './auth/kosync.js';
import { hashPassword, validatePasswordStrength } from './auth/password.js';
import type { UsersRepo } from './repos/users.js';

/**
 * Si aucun utilisateur n'existe, crée le compte administrateur depuis `ADMIN_USER` / `ADMIN_PASSWORD`.
 * Sa clé de sync initiale est aléatoire : il la génère ensuite depuis l'écran Réglages. Refuse de démarrer si les variables manquent ou sont faibles.
 */
export async function bootstrapAdmin(users: UsersRepo, config: Pick<Config, 'adminUser' | 'adminPassword'>): Promise<boolean> {
  if (users.count() > 0) return false;
  const { adminUser, adminPassword } = config;
  if (!adminUser || !adminPassword) {
    throw new ConfigError(
      'Aucun utilisateur en base : définissez ADMIN_USER et ADMIN_PASSWORD pour créer le compte administrateur au premier démarrage.',
    );
  }
  const weakness = validatePasswordStrength(adminPassword);
  if (weakness) throw new ConfigError(`ADMIN_PASSWORD refusé : ${weakness}`);
  users.create({
    username: adminUser,
    passwordHash: await hashPassword(adminPassword),
    syncKeyMd5: randomSyncKeyMd5(),
    role: 'admin',
  });
  return true;
}
