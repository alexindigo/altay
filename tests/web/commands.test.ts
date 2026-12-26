import { assert, assertEquals } from '@std/assert';
import { INSTALLATIONS } from '../../src/admin/types.ts';
import { commandsFor } from '../../web/src/client/commands.ts';

const read = (path: string) =>
  Deno.readTextFile(new URL(`../../${path}`, import.meta.url));

Deno.test('the pages show the commands of the guide', async () => {
  const blocks = [
    ...(await read('docs/INSTALL.md')).matchAll(/```sh\n([^`]+)\n```/g),
  ].map(([, block]) => block);
  for (const { backup, restore } of commandsFor(null)) {
    assert(blocks.includes(backup), backup);
    assert(blocks.includes(restore), restore);
  }
});

Deno.test('only the commands for this installation, or all when it is not known', () => {
  const each = INSTALLATIONS.map((one) => commandsFor(one));
  assertEquals(each.map(({ length }) => length), [1, 1, 1]);
  assertEquals(commandsFor(null), each.flat());
});

Deno.test('everything that installs Altay says what it is', async () => {
  const says = async (path: string, line: string) =>
    assert((await read(path)).split('\n').includes(line), path);
  await says('Dockerfile', 'ENV ALTAY_INSTALLATION=docker');
  const compose = '      ALTAY_INSTALLATION: compose';
  await says('deploy/docker/compose.home.yml', compose);
  await says('deploy/docker/compose.facade.yml', compose);
  await says(
    'deploy/systemd/altay.service',
    'Environment=ALTAY_INSTALLATION=service',
  );
});
