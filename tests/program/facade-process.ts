// For tests only: `altay serve` as a Facade that gets its certificate from an authority on this machine. The real
// `main.ts` would ask Let's Encrypt as soon as it is paired.
//
//   deno run --allow-net=127.0.0.1 ... tests/program/facade-process.ts <directory URL> <file with the root>
import { serve } from '#altay/program/serve.ts';

const [directory, root] = Deno.args;
if (new URL(directory).hostname !== '127.0.0.1') {
  throw new Error('only an authority on this machine');
}
Deno.exit(
  await serve({
    directories: { production: directory, staging: directory },
    roots: [Deno.readTextFileSync(root)],
  }),
);
