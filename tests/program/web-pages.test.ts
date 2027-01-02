import { assertEquals, assertStringIncludes } from '@std/assert';
import { toFileUrl } from '@std/path';
import type { PublicHandler } from '#altay/net/public-server.ts';
import { openPages } from '#altay/program/web-pages.ts';

async function withPages(
  files: Record<string, string | Uint8Array>,
  work: (pages: PublicHandler | null, folder: URL) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir();
  try {
    for (const [name, content] of Object.entries(files)) {
      const path = `${dir}/${name}`;
      await Deno.mkdir(path.slice(0, path.lastIndexOf('/')), {
        recursive: true,
      });
      await Deno.writeFile(
        path,
        typeof content === 'string'
          ? new TextEncoder().encode(content)
          : content,
      );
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

Deno.test('local artwork and fonts keep their bytes, types and protection', async () => {
  const assets = [
    ['assets/ridge-dark.png', 'image/png', new Uint8Array([137, 80, 0, 255])],
    ['assets/regular.ttf', 'font/ttf', new Uint8Array([0, 1, 128, 255])],
  ] as const;
  const files = {
    'index.html': '',
    ...Object.fromEntries(assets.map(([name, , bytes]) => [name, bytes])),
  };
  await withPages(files, async (pages) => {
    for (const [name, type, bytes] of assets) {
      const path = `/${name}`;
      const get = await ask(pages!, path);
      assertEquals(get.status, 200);
      assertEquals(await get.bytes(), bytes);
      assertEquals(get.headers.get('content-type'), type);
      assertEquals(get.headers.get('x-content-type-options'), 'nosniff');
      assertEquals(get.headers.get('referrer-policy'), 'no-referrer');
      assertEquals(get.headers.get('cache-control'), 'no-cache');
      assertEquals(
        get.headers.get('content-security-policy'),
        "default-src 'none'; script-src 'self'; " +
          "style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
          "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      const etag = get.headers.get('etag');
      assertEquals(typeof etag, 'string');
      const head = await ask(pages!, path, { method: 'HEAD' });
      assertEquals(head.status, 200);
      assertEquals(await head.bytes(), new Uint8Array());
      assertEquals([...head.headers], [...get.headers]);
      const cached = await ask(pages!, path, {
        headers: { 'if-none-match': etag! },
      });
      assertEquals(cached.status, 304);
      assertEquals(await cached.bytes(), new Uint8Array());
      assertEquals([...cached.headers], [...get.headers]);
    }
  });
});

Deno.test('nothing else is served', async () => {
  const files = {
    'index.html': '',
    'notes.md': 'mine',
    'assets/unknown.bin': new Uint8Array([0, 255]),
  };
  await withPages(files, async (pages) => {
    for (
      const path of [
        '/notes.md',
        '/assets/unknown.bin',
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
