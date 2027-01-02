// The built web pages: a few files, read once at the start.
import { encodeHex } from '@std/encoding';
import { parseEntityTags } from '#altay/dav/headers.ts';
import type { PublicHandler } from '#altay/net/public-server.ts';

const FOLDER = new URL('../../web/dist/', import.meta.url);

const TYPES: Record<string, string> = {
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  txt: 'text/plain; charset=utf-8',
  woff2: 'font/woff2',
};

/** Only what Altay itself serves: no code, picture or connection from anywhere else, and no page around it. */
const PROTECTION = {
  'content-security-policy': "default-src 'none'; script-src 'self'; " +
    "style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

type Page = { bytes: Uint8Array<ArrayBuffer>; headers: Record<string, string> };

/** `null` when there are no pages, as in a checkout where nobody has built them. */
export async function openPages(
  folder: URL = FOLDER,
): Promise<PublicHandler | null> {
  const pages = new Map<string, Page>();
  try {
    await collect(folder, '/', pages);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
  const index = pages.get('/index.html');
  if (index === undefined) return null;
  pages.set('/', index);
  return (request) => servePage(request, pages);
}

async function collect(
  folder: URL,
  path: string,
  pages: Map<string, Page>,
): Promise<void> {
  for await (const { name, isDirectory } of Deno.readDir(folder)) {
    const url = new URL(encodeURIComponent(name), folder);
    if (isDirectory) {
      await collect(new URL(`${url.href}/`), `${path}${name}/`, pages);
      continue;
    }
    // Something that is not expected in the build is not served.
    const type = TYPES[name.slice(name.lastIndexOf('.') + 1)];
    if (type === undefined) continue;
    const bytes = await Deno.readFile(url);
    pages.set(path + name, { bytes, headers: await headersOf(bytes, type) });
  }
}

/** The browser asks each time whether its copy is still right, so an update of Altay is seen at once. */
async function headersOf(
  bytes: Uint8Array<ArrayBuffer>,
  type: string,
): Promise<Record<string, string>> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const etag = `"${encodeHex(new Uint8Array(digest)).slice(0, 32)}"`;
  return {
    ...PROTECTION,
    'content-type': type,
    'cache-control': 'no-cache',
    etag,
  };
}

/** RFC 9110, section 13.1.2: any of a list, weak or not, or `*` for whatever there is. */
function hasCopy(asked: string | null, etag: string): boolean {
  if (asked === null) return false;
  return asked.trim() === '*' ||
    (parseEntityTags(asked) ?? []).some(({ tag }) => tag === etag);
}

function servePage(request: Request, pages: Map<string, Page>): Response {
  const page = pages.get(new URL(request.url).pathname);
  if (page === undefined) return new Response(null, { status: 404 });
  const { bytes, headers } = page;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  if (hasCopy(request.headers.get('if-none-match'), headers.etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : bytes, { headers });
}
