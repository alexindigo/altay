// For tests only: `altay serve` with an authority on this machine. After pairing, the real `main.ts` would ask Let's
// Encrypt: as a Facade for a certificate, and as Home to revoke an old one. Names lead where `network.ts` says.
//
//   deno run --allow-net=127.0.0.1 ... tests/program/serve-process.ts <directory URL> <file with the root>
import { serve } from '#altay/program/serve.ts';
import { HomeDns } from './network.ts';

const [directory, root] = Deno.args;
if (new URL(directory).hostname !== '127.0.0.1') {
  throw new Error('only an authority on this machine');
}
Deno.exit(
  await serve({
    directories: { production: directory, staging: directory },
    roots: [Deno.readTextFileSync(root)],
    lookup: new HomeDns().lookup,
  }),
);
