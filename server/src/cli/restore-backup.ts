import { statSync } from 'node:fs';
import { ConfigError, loadConfig } from '../config.js';
import { RestoreError, restoreBackup } from '../server-backup/restore.js';

/**
 * Restaure une sauvegarde téléchargée depuis le site, serveur arrêté. Voir docs/INSTALL.md.
 * Usage : node server/dist/cli/restore-backup.js <sauvegarde.zip> [--check]
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const [archive, ...extra] = args.filter((arg) => arg !== '--check');
  if (!archive || extra.length > 0 || archive.startsWith('-')) throw new ConfigError('Usage : restore-backup <sauvegarde.zip> [--check]');
  const config = loadConfig(process.env);
  const owner = statSync(config.dataDir, { throwIfNoEntry: false })?.uid;
  // Des fichiers créés par root seraient illisibles pour le serveur, qui tourne avec un autre utilisateur.
  if (process.getuid?.() === 0 && owner !== undefined && owner !== 0) {
    throw new ConfigError(`Lancez cette commande avec l'utilisateur ${owner}, propriétaire de ${config.dataDir}, et non root.`);
  }

  process.stdout.write('Vérification de la sauvegarde…\n');
  const { summary, files, missingBooks, previous } = await restoreBackup(config, archive, { checkOnly });
  const date = new Date(summary.created_at * 1000).toISOString().slice(0, 16).replace('T', ' ');
  process.stdout.write(`Sauvegarde du ${date} UTC (Elzevir ${summary.elzevir}), ${files} fichiers : intègre.\n`);
  if (!summary.books) process.stdout.write('ATTENTION : cette sauvegarde ne contient pas les fichiers des livres. Ceux du dossier de données sont gardés.\n');
  if (missingBooks > 0) process.stdout.write(`ATTENTION : ${missingBooks} livre(s) de la bibliothèque sans fichier.\n`);
  if (checkOnly) process.stdout.write("Rien n'a été modifié.\n");
  else {
    process.stdout.write(`Restauration terminée dans ${config.dataDir}. Vous pouvez démarrer le serveur.\n`);
    if (previous) process.stdout.write(`Les données remplacées sont dans ${previous} : à supprimer une fois le serveur vérifié.\n`);
  }
}

main().catch((error: unknown) => {
  const expected = error instanceof RestoreError || error instanceof ConfigError;
  process.stderr.write(`${expected ? error.message : `Échec : ${error instanceof Error ? error.message : String(error)}`}\nLes données n'ont pas été modifiées.\n`);
  process.exit(1);
});
