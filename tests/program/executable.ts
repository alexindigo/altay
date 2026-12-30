// The executable itself, with the permissions that are built into it: each command, and both nodes.
//   deno task test:binary     needs what `deploy/build-binary.sh` has built for this machine
// Home and Facade are never paired here, because the executable knows only the real certificate authority.
import { assert, assertEquals } from '@std/assert';
import { fromFileUrl } from '@std/path';
import { altay, altayPassword, Program, useExecutable } from './processes.ts';
import { browserAt, facadeEnvironment, PASSWORD, setUp } from './household.ts';
import { HomeFolder } from './setup.ts';
import metadata from '../../deno.json' with { type: 'json' };

const arch = Deno.build.arch === 'aarch64' ? 'arm64' : Deno.build.arch;
useExecutable(
  fromFileUrl(new URL(`../../dist/altay-linux-${arch}`, import.meta.url)),
);

const errors = ({ log }: Program) =>
  log.filter((line) => line.split(' ')[1] === 'error');

async function serving(
  environment: Record<string, string>,
  work: (own: Record<string, string>, program: Program) => Promise<void>,
): Promise<void> {
  await using program = await Program.run(environment);
  const own = { ...environment, ALTAY_HTTP_PORT: String(program.ports.http) };
  await work(own, program);
  await program.stop();
  assertEquals(errors(program), []);
}

Deno.test('Home: it runs, and so does each command', async () => {
  await using folder = new HomeFolder();
  const { environment, dir } = folder;
  assert((await altay(['--help'], environment)).includes('Usage'));
  const { version } = metadata;
  assertEquals(await altay(['--version'], environment), `altay ${version}\n`);
  const file = `${dir}/backup.sqlite`;
  // Home reads the list of authorities when it starts, and an error in the log would say that it may not.
  await serving(environment, async (own, program) => {
    await altay(['health'], own);
    const browser = await setUp(program);
    await altay(['backup', file], own);
    const password = 'another long password';
    await altayPassword('anna', password, own);
    await browser.signIn('anna', password);
    assertEquals((await browser.call('GET /overview')).attention, []);
    // The page "About Altay" shows it.
    const session = await browser.call('GET /session');
    assert(session.state === 'signed-in');
    assertEquals(session.version, version);
    const page = await fetch(`http://127.0.0.1:${program.ports.http}/`);
    await page.body?.cancel();
    assertEquals(page.status, 200);
  });
  await altay(['restore', file], environment);
  await serving(environment, async (_, program) => {
    const browser = browserAt(program);
    await browser.signIn('anna', PASSWORD); // That of the backup.
    assertEquals((await browser.call('GET /recovery')).state, 'review');
  });
});

Deno.test('a Facade: it runs, and can be unpaired', async () => {
  await using folder = new HomeFolder();
  const environment = facadeEnvironment(`${folder.dir}/facade`, 0);
  await serving(environment, async (own) => {
    await altay(['health'], own);
  });
  await altay(['unpair', '--yes'], environment);
});
