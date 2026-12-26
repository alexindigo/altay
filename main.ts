// Altay is one program with two roles, Home and Facade.
import metadata from './deno.json' with { type: 'json' };
import {
  isFileCommand,
  runFileCommand,
  runHealth,
  runPassword,
  runUnpair,
} from './src/program/commands.ts';
import { serve } from './src/program/serve.ts';

const USAGE = `Usage: altay [command]

  serve            Run the server (default)
  backup <file>    Copy the data of Home into a new file, also while it runs
  restore <file>   Put a backup in place of the data of a stopped Home
  unpair           End the pairing of a stopped Facade, and remove its data
  password <name>  Set a new web password for this username, also while it runs
  health           Ask the Altay on this machine whether it works
  --version        Show the version
  --help           Show this text

The settings are explained in defaults/altay.toml.`;

/** Returns the exit code. */
async function main(args: string[]): Promise<number> {
  const [command = 'serve', ...rest] = args;
  if (isFileCommand(command)) {
    return rest.length === 1
      ? await runFileCommand(command, rest[0])
      : misused();
  }
  if (command === 'unpair') {
    const isCertain = rest[0] === '--yes';
    return rest.length === (isCertain ? 1 : 0)
      ? await runUnpair(isCertain)
      : misused();
  }
  if (command === 'password') {
    if (rest.length === 1) return await runPassword(rest[0]);
    console.error(
      'Use: altay password <name>. It asks for the password, which must not be a part of the command.',
    );
    return 2;
  }
  if (rest.length > 0) return misused();
  switch (command) {
    case 'serve':
      return await serve();
    case 'health':
      return await runHealth();
    case '--version':
      console.log(`altay ${metadata.version}`);
      return 0;
    case '--help':
      console.log(USAGE);
      return 0;
    default:
      return misused();
  }
}

function misused(): number {
  console.error('This is not a command of Altay. See altay --help.');
  return 2;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
