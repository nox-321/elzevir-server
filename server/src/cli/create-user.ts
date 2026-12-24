import { randomSyncKeyMd5 } from '../auth/kosync.js';
import { hashPassword, validatePasswordStrength } from '../auth/password.js';
import { ConfigError, ensureDataDirs, loadConfig } from '../config.js';
import { openDatabase } from '../db.js';
import { UsersRepo, type Role } from '../repos/users.js';

/**
 * Crée un compte sans passer par l'interface : secours quand plus aucun administrateur ne peut se connecter.
 * La clé de sync initiale est aléatoire : l'utilisateur génère la sienne depuis l'écran Réglages.
 * Usage : NEW_USER_PASSWORD=… npm run create-user --workspace server -- <identifiant> [admin|member]
 */
async function main(): Promise<void> {
  const [username, roleArgument = 'member'] = process.argv.slice(2);
  const password = process.env['NEW_USER_PASSWORD'];
  if (!username || !password) {
    throw new ConfigError('Usage : NEW_USER_PASSWORD=… create-user <identifiant> [admin|member]');
  }
  if (roleArgument !== 'admin' && roleArgument !== 'member') throw new ConfigError('Le rôle doit être « admin » ou « member ».');
  const weakness = validatePasswordStrength(password);
  if (weakness) throw new ConfigError(weakness);

  const config = loadConfig(process.env);
  ensureDataDirs(config);
  const users = new UsersRepo(openDatabase(config.databasePath));
  if (users.findByUsername(username)) throw new ConfigError(`L'identifiant « ${username} » existe déjà.`);
  const role: Role = roleArgument;
  users.create({ username, passwordHash: await hashPassword(password), syncKeyMd5: randomSyncKeyMd5(), role });
  process.stdout.write(`Compte « ${username} » (${role}) créé.\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
