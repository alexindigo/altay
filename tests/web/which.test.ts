import { assertEquals, assertThrows } from '@std/assert';
import { chooseBrowser, isInPath } from './browser/which.ts';

Deno.test('the browser is the one that is set, or the first one there is', () => {
  const chrome = (name: string) => name.startsWith('google-chrome');
  assertEquals(chooseBrowser('/opt/mine', chrome), '/opt/mine');
  assertEquals(chooseBrowser(undefined, chrome), 'google-chrome-stable');
  assertEquals(chooseBrowser('', () => true), 'chromium');
  assertThrows(() => chooseBrowser(undefined, () => false), Error, 'set ALTAY');
});

Deno.test('a file that cannot be run is not a browser', async () => {
  const folder = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(`${folder}/chromium`, '', { mode: 0o644 });
    await Deno.writeTextFile(`${folder}/google-chrome`, '', { mode: 0o755 });
    const exists = (name: string) => isInPath(name, `:/none:${folder}`);
    assertEquals(chooseBrowser(undefined, exists), 'google-chrome');
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});
