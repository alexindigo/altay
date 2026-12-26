import { assertEquals, assertStringIncludes } from '@std/assert';
import { toFileUrl } from '@std/path';
import type { PublicHandler } from '#altay/net/public-server.ts';
import { openPages } from '#altay/program/web-pages.ts';

async function withPages(
  files: Record<string, string>,
  work: (pages: PublicHandler | null, folder: URL) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir();
  try {
    for (const [name, text] of Object.entries(files)) {
      const path = `${dir}/${name}`;
      await Deno.mkdir(path.slice(0, path.lastIndexOf('/')), {
        recursive: true,
      });
      await Deno.writeTextFile(path, text);
    }
    const folder = toFileUrl(`${dir}/`);
    await work(await openPages(folder), folder);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

const ask = async (
  pages: PublicHandler,
  path: string,
  init: RequestInit = {},
) =>
  await pages(new Request(`http://altay${path}`, init), {
    remoteAddress: undefined,
  });

Deno.test('the pages are served with their type and protection', async () => {
  const files = { 'index.html': '<p>hi</p>', 'assets/a-1.js': 'x()' };
  await withPages(files, async (pages) => {
    const index = await ask(pages!, '/');
    assertEquals(await index.text(), '<p>hi</p>');
    assertEquals(index.headers.get('content-type'), 'text/html; charset=utf-8');
    assertStringIncludes(
      index.headers.get('content-security-policy')!,
      "default-src 'none'",
    );
    const script = await ask(pages!, '/assets/a-1.js');
    assertEquals(await script.text(), 'x()');
    const etag = script.headers.get('etag')!;
    for (
      const [asked, status] of [
        [etag, 304],
        [`W/${etag}`, 304],
        [`"other", ${etag}`, 304],
        ['*', 304],
        ['"other"', 200],
        ['nonsense', 200],
      ] as const
    ) {
      const again = await ask(pages!, '/assets/a-1.js', {
        headers: { 'if-none-match': asked },
      });
      assertEquals([asked, again.status], [asked, status]);
    }
    const head = await ask(pages!, '/', { method: 'HEAD' });
    assertEquals([head.status, await head.text()], [200, '']);
    assertEquals((await ask(pages!, '/', { method: 'POST' })).status, 405);
  });
});

Deno.test('nothing else is served', async () => {
  const files = { 'index.html': '', 'notes.md': 'mine' };
  await withPages(files, async (pages) => {
    for (
      const path of [
        '/notes.md',
        '/assets/',
        '/../deno.json',
        '/..%2fdeno.json',
      ]
    ) {
      assertEquals((await ask(pages!, path)).status, 404);
    }
  });
});

Deno.test('without a build there are no pages', async () => {
  await withPages({ 'a.js': '' }, async (pages, folder) => {
    assertEquals(pages, null);
    assertEquals(await openPages(new URL('none/', folder)), null);
  });
});
