// The driver itself: a browser that goes away is a failure, not an endless wait.
import { assertEquals, assertRejects } from '@std/assert';
import { isOutside, startChromium } from './chromium.ts';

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
