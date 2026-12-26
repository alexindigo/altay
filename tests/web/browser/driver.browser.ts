// The driver itself: a browser that goes away is a failure, not an endless wait.
import { assert, assertEquals, assertRejects } from '@std/assert';
import { argumentsFor, isOutside, startChromium } from './chromium.ts';

Deno.test('pending and later calls fail when Chromium goes away', async () => {
  const chromium = await startChromium();
  const page = await chromium.open();
  const pending = assertRejects(
    () => page.evaluate('new Promise(() => {})'),
    Error,
    'gone',
  );
  await chromium.close();
  await pending;
  await assertRejects(() => page.evaluate('1'), Error, 'gone');
});

Deno.test('a browser that ends at once says why', async () => {
  const folder = await Deno.makeTempDir();
  const browser = `${folder}/browser`;
  const script = '#!/bin/sh\necho "no usable sandbox" >&2\nexit 3\n';
  await Deno.writeTextFile(browser, script, { mode: 0o755 });
  try {
    const error = await assertRejects(() => startChromium(browser), Error);
    assert(error.message.includes('ended with code 3'), error.message);
    assert(error.message.includes('no usable sandbox'), error.message);
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});

Deno.test('only the runners of GitHub go without the sandbox', () => {
  const has = (isOnGitHub: boolean) =>
    argumentsFor('/x', isOnGitHub).includes('--no-sandbox');
  assertEquals([has(true), has(false)], [true, false]);
});

Deno.test('only this machine is not outside', () => {
  const urls = [
    'http://127.0.0.1:8000/x',
    'data:text/plain,x',
    'about:blank',
    'http://127.0.0.1.example.org/x',
    'https://example.org/',
  ];
  assertEquals(urls.map(isOutside), [false, false, false, true, true]);
});
