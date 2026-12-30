// Which part of Altay answers a request.
import { type ApiHandler, isApiRequest } from '#altay/admin/app.ts';
import { isHandoverRequest } from '#altay/admin/handover.ts';
import { type DavHandler, isDavRequest } from '#altay/dav/app.ts';
import type { PublicHandler } from '#altay/net/public-server.ts';
import { HEALTH } from './health.ts';
import type { Log } from './log.ts';

export function encrypted(dav: DavHandler, web: PublicHandler): PublicHandler {
  return (request, info) =>
    isDavRequest(request.method, new URL(request.url).pathname)
      ? dav(request, info)
      : web(request, info);
}

/** Apps do not send a password without encryption, or should not. So nobody can use calendars here. */
export function unencrypted(web: PublicHandler): PublicHandler {
  return (request, info) =>
    isDavRequest(request.method, new URL(request.url).pathname)
      ? refusal()
      : web(request, info);
}

function refusal(): Response {
  return new Response(
    'Calendars and contacts need an encrypted connection. Use an address that begins with https://\n',
    {
      status: 403,
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      },
    },
  );
}

/** 200 only if the database can be read too. What is wrong stays in the log. */
export function withHealth(
  check: () => Promise<unknown>,
  others: PublicHandler,
  report: (error: unknown) => void,
): PublicHandler {
  return async (request, info) => {
    if (new URL(request.url).pathname !== HEALTH) return others(request, info);
    try {
      await check();
      return new Response('ok\n', { headers: { 'cache-control': 'no-store' } });
    } catch (error) {
      report(error);
      return new Response(null, { status: 503 });
    }
  };
}

/** For the Facade: strangers learn nothing about it, only the check on the same machine does. */
export function forThisMachine(
  bind: string,
  check: () => Promise<unknown>,
  others: PublicHandler,
  report: (error: unknown) => void,
): PublicHandler {
  const health = withHealth(check, others, report);
  return (request, info) =>
    (isThisMachine(info.remoteAddress, bind) ? health : others)(request, info);
}

/** A server that listens at one address is also asked from that address. */
export function isThisMachine(
  address: string | undefined,
  bind: string,
): boolean {
  const plain = address?.replace(/^::ffff:/, '');
  return plain !== undefined &&
    (plain === '::1' || plain.startsWith('127.') || plain === bind);
}

/** The Facade has no pages. */
export function nothing(): Response {
  return new Response(null, { status: 404 });
}

/** What a browser asks for: the web API, a profile on its way to a phone, and the pages. */
export function forBrowsers(
  api: ApiHandler,
  handover: PublicHandler,
  pages: PublicHandler | null,
): PublicHandler {
  return (request, info) => {
    const { pathname } = new URL(request.url);
    if (isApiRequest(pathname)) return api(request, info);
    if (isHandoverRequest(pathname)) return handover(request, info);
    return (pages ?? placeholder)(request, info);
  };
}

/** When the pages were not built. */
function placeholder(request: Request): Response {
  const { pathname } = new URL(request.url);
  if (request.method !== 'GET' || pathname !== '/') {
    return new Response(null, { status: 404 });
  }
  return new Response('Altay is running.\n', {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/** With the level `debug`: what was asked and answered, but not by whom or about what. */
export function logged(handler: PublicHandler, log: Log): PublicHandler {
  return async (request, info) => {
    const response = await handler(request, info);
    log.debug('request', {
      method: request.method,
      status: response.status,
    });
    return response;
  };
}
