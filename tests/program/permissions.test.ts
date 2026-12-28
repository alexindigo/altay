// The tests must not be allowed more than the program, or they do not notice what it lacks. All permissions of the
// program are in `deno.json`, and the executable is built with them.
import { assert, assertEquals } from '@std/assert';
import { rootCertificates } from 'node:tls';
import metadata from '../../deno.json' with { type: 'json' };

const read = (name: string) =>
  Deno.readTextFile(new URL(`../../${name}`, import.meta.url));

const isGranted = (one: Deno.PermissionDescriptor) =>
  Deno.permissions.querySync(one).state === 'granted';

Deno.test('the tests have the permissions of the program, and no others', () => {
  const { program } = metadata.permissions;
  const kinds = ['read', 'write', 'net', 'env', 'run', 'ffi', 'sys'] as const;
  assertEquals(
    kinds.filter((name) => isGranted({ name })),
    kinds.filter((name) => (program as Record<string, unknown>)[name] === true),
  );
  assertEquals(program.sys, ['ca']);
  assert(rootCertificates.length > 0);
});

Deno.test('the executable and the tests take them from the same place', async () => {
  const build = await read('deploy/build-binary.sh');
  for (const text of [build, metadata.tasks.test]) {
    assert(text.includes(' -P=program'));
    assert(!/--allow-| -A\b/.test(text));
  }
});
