import { assertEquals, assertThrows } from '@std/assert';
import { chooseBrowser } from './browser/which.ts';

Deno.test('the browser is the one that is set, or the first one there is', () => {
  const chrome = (name: string) => name.startsWith('google-chrome');
  assertEquals(chooseBrowser('/opt/mine', chrome), '/opt/mine');
  assertEquals(chooseBrowser(undefined, chrome), 'google-chrome-stable');
  assertEquals(chooseBrowser('', () => true), 'chromium');
  assertThrows(() => chooseBrowser(undefined, () => false), Error, 'set ALTAY');
});
