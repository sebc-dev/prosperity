import { parseArgs } from 'node:util';
import { createDatabase } from '../composition/database.ts';
import { createLogger } from '../composition/logger.ts';
import { issueRescueLink } from '../composition/rescue.ts';
import { loadRescueConfigFromProcess } from '../config/index.ts';
import { systemClock } from '../shared/clock.ts';

// Commande de secours du serveur (D-13), lancée DANS le conteneur par quelqu'un qui a un shell sur
// `kfzserver` : node src/cli/issue-reattachment-link.ts --member <email>
// Sa seule fonction est d'émettre un lien de rattachement (nouvel appareil) de 1 h pour un membre
// actif, par exemple l'unique admin qui a perdu sa passkey. Le code est écrit une fois sur la sortie
// standard ; l'acte est audité (acteur `cli`). Codes de sortie : 0 lien émis, 1 refus (membre inconnu
// ou révoqué, configuration ou base inutilisables), 2 usage.

const REFUSED_EXIT = 1;
const USAGE_EXIT = 2;
const USAGE = 'usage : node src/cli/issue-reattachment-link.ts --member <email>';

/** L'email demandé, ou `undefined` si les arguments ne sont pas exactement `--member <email>`. */
function memberOf(args: readonly string[]): string | undefined {
  try {
    const parsed = parseArgs({
      args: [...args],
      options: { member: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    });
    const email = parsed.values.member?.trim();
    return email === undefined || email === '' ? undefined : email;
  } catch {
    return undefined;
  }
}

/** Émet le lien et l'écrit sur la sortie standard ; rend le code de sortie. */
async function issue(email: string): Promise<number> {
  const config = loadRescueConfigFromProcess();
  const logger = createLogger({ logLevel: 'error' }, process.stderr);
  const db = createDatabase(config.databaseUrl, logger);
  try {
    const issued = await issueRescueLink({ db, clock: systemClock, email });
    if (!issued.ok) {
      process.stderr.write(`aucun lien émis : ${issued.error}\n`);
      return REFUSED_EXIT;
    }
    process.stdout.write(
      `${issued.value.code}\n` +
        `Valable jusqu'au ${issued.value.expiresAt.toString()}, à usage unique ; ` +
        `à saisir dans « J'ai une invitation » depuis claude.ai (${config.publicOrigin}).\n`,
    );
    return 0;
  } finally {
    await db.destroy();
  }
}

async function main(args: readonly string[]): Promise<number> {
  const email = memberOf(args);
  if (email === undefined) {
    process.stderr.write(`${USAGE}\n`);
    return USAGE_EXIT;
  }
  try {
    return await issue(email);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'erreur inattendue'}\n`);
    return REFUSED_EXIT;
  }
}

process.exitCode = await main(process.argv.slice(2));
