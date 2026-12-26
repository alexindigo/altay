// Altay is one program with two roles, Home and Facade.
import metadata from './deno.json' with { type: 'json' };
import { serve } from './src/program/serve.ts';

const USAGE = `Usage: altay [command]

  serve            Run the server (default)
  --version        Show the version
  --help           Show this text

The settings are explained in defaults/altay.toml.`;

/** Returns the exit code. */
async function main(args: string[]): Promise<number> {
  const [command = 'serve', ...rest] = args;
  if (rest.length > 0) return misused();
  switch (command) {
    case 'serve':
      return await serve();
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
  console.error('Unknown command. See altay --help.');
  return 2;
}

if (import.meta.main) Deno.exit(await main(Deno.args));
