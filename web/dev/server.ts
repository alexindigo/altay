// Serves the built pages with the headers that they have to work with, and answers their calls from invented data.
// Each visitor has a household of their own. `deno task build`, then `deno task dev`, then open /dev/.
import { createHome, type Home, Refused } from './home.ts';
import { makeHousehold, NOW } from './household.ts';
import { type Screen, screens } from './screens.ts';

const dist = new URL('../dist/', import.meta.url);

/** Only here: `/dev/sign-in/<device>` is what the app on that device would do. */
const SIGN_IN = '/dev/sign-in/';

const types: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  png: 'image/png',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  txt: 'text/plain; charset=utf-8',
};

const headers = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Date': new Date(NOW).toUTCString(),
};

/** With the clock of that Home, which goes on. */
const answerHeaders = (home: Home) => ({
  ...headers,
  'Date': new Date(home.now()).toUTCString(),
});

const missing = () => new Response('Not found', { status: 404, headers });

async function file(path: string): Promise<Response> {
  const name = path === '/' ? 'index.html' : path.slice(1);
  if (!/^[\w./-]+$/.test(name) || name.includes('..')) {
    return missing();
  }
  try {
    const type = types[name.split('.').pop() ?? ''] ??
      'application/octet-stream';
    return new Response(await Deno.readFile(new URL(name, dist)), {
      headers: { ...headers, 'Content-Type': type },
    });
  } catch {
    return missing();
  }
}

function startUrl({ scenario, as, hash }: Screen): string {
  const query = new URLSearchParams({ scenario, ...as && { as }, hash });
  return `/dev/start?${query}`;
}

function guide(): Response {
  const rows = screens.map((screen) =>
    `<li><a href="${
      startUrl(screen).replaceAll('&', '&amp;')
    }">${screen.title}</a>${
      screen.steps ? ` / then: ${JSON.stringify(screen.steps)}` : ''
    }</li>`
  ).join('\n');
  return new Response(
    `<!doctype html><title>Screens</title><h1>Screens</h1><ol>${rows}</ol>`,
    { headers: { ...headers, 'Content-Type': types.html } },
  );
}

export function createDevServer(): (request: Request) => Promise<Response> {
  const visitors = new Map<string, Home>();

  function start(url: URL): Response {
    const id = crypto.randomUUID();
    const started = Date.now();
    const { searchParams } = url;
    visitors.set(
      id,
      createHome(
        makeHousehold(
          searchParams.get('scenario') ?? 'everyday',
          searchParams.get('as') ?? undefined,
        ),
        () => NOW + Date.now() - started,
      ),
    );
    return new Response(null, {
      status: 303,
      headers: {
        ...headers,
        'Location': `/${searchParams.get('hash') ?? ''}`,
        'Set-Cookie': `dev=${id}; Path=/; HttpOnly; SameSite=Strict`,
      },
    });
  }

  async function api(home: Home, request: Request, url: URL) {
    const headers = answerHeaders(home);
    const path = new URL(url);
    path.pathname = url.pathname.slice('/api/v1'.length);
    try {
      if (
        request.method !== 'GET' && request.headers.get('Origin') !== url.origin
      ) throw new Refused('bad_origin', 'This came from another website.');
      const text = await request.text();
      const answer = home.answer(
        request.method,
        path,
        text ? JSON.parse(text) : null,
      );
      return answer === null
        ? new Response(null, { status: 204, headers })
        : Response.json(answer, { headers });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return Response.json(error.failure, { status: error.status, headers });
    }
  }

  /** Without the cookie of a visitor, as a phone asks. The real page for a wrong address is in `handover.ts`. */
  function handOver(url: URL): Response {
    const code = url.pathname.slice('/p/'.length);
    for (const home of visitors.values()) {
      const profile = home.profile(code);
      if (profile === null) continue;
      return new Response(profile, {
        headers: {
          ...headers,
          'Content-Type': 'application/x-apple-aspen-config',
          'Content-Disposition': 'attachment; filename="altay.mobileconfig"',
        },
      });
    }
    return missing();
  }

  return async function answer(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/p/')) {
      return request.method === 'GET' ? handOver(url) : missing();
    }
    if (url.pathname === '/dev/') return guide();
    if (url.pathname === '/dev/start') return start(url);
    const signsIn = url.pathname.startsWith(SIGN_IN);
    if (!signsIn && !url.pathname.startsWith('/api/v1/')) {
      return await file(url.pathname);
    }
    const id = /(?:^|; )dev=([\w-]+)/.exec(request.headers.get('Cookie') ?? '');
    const home = visitors.get(id?.[1] ?? '');
    if (home && signsIn) {
      home.seen(url.pathname.slice(SIGN_IN.length));
      return new Response(null, { status: 204, headers });
    }
    return home ? await api(home, request, url) : Response.json({
      error: 'internal',
      message: 'Choose a screen at /dev/ first.',
    }, { status: 500, headers });
  };
}

if (import.meta.main) {
  Deno.serve({ hostname: '127.0.0.1', port: 8420 }, createDevServer());
}
