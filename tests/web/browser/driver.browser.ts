// The driver itself: a browser that goes away is a failure, not an endless wait.
import { assert, assertEquals, assertRejects } from '@std/assert';
import { argumentsFor, isOutside, startChromium } from './chromium.ts';
import { findBrowser } from './which.ts';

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

/** It starts something that goes on after it, and holds what it prints to. */
async function withLauncher(
  after: string,
  work: (launcher: string, isLeftRunning: () => boolean) => Promise<void>,
): Promise<void> {
  const folder = await Deno.makeTempDir();
  const launcher = `${folder}/launcher`;
  const pid = () => Number(Deno.readTextFileSync(`${folder}/pid`));
  const script = `#!/bin/sh\nsleep 90 &\necho $! >${folder}/pid\n${after}\n`;
  await Deno.writeTextFile(launcher, script, { mode: 0o755 });
  const isLeftRunning = () => {
    try {
      Deno.kill(pid(), 'SIGKILL');
      return true;
    } catch {
      return false;
    }
  };
  try {
    await work(launcher, isLeftRunning);
  } finally {
    isLeftRunning();
    await Deno.remove(folder, { recursive: true });
  }
}

Deno.test('nobody waits for what a browser has left behind', async () => {
  await withLauncher(`exec '${findBrowser()}' "$@"`, async (file, isLeft) => {
    const chromium = await startChromium(file);
    await chromium.close();
    assertEquals(isLeft(), true);
  });
  await withLauncher('echo no luck >&2; exit 4', async (file, isLeft) => {
    const error = await assertRejects(() => startChromium(file), Error);
    assert(error.message.includes('no luck'), error.message);
    assertEquals(isLeft(), true);
  });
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
    'http://altay.home/',
    'http://127.0.0.1.example.org/x',
    'https://example.org/',
  ];
  assertEquals(urls.map(isOutside), [
    false,
    false,
    false,
    false,
    true,
    true,
  ]);
});
