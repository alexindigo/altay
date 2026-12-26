// Which part of Altay answers a request.
import { type DavHandler, isDavRequest } from '#altay/dav/app.ts';
import type { PublicHandler } from '#altay/net/public-server.ts';
import type { Log } from './log.ts';

export const HEALTH = '/health';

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

/** Until there are web pages. `HEALTH` only says that requests are answered. */
export function placeholder(request: Request): Response {
  const { pathname } = new URL(request.url);
  const isRead = request.method === 'GET' || request.method === 'HEAD';
  const text = !isRead
    ? null
    : pathname === HEALTH
    ? 'ok\n'
    : pathname === '/'
    ? 'Altay is running.\n'
    : null;
  if (text === null) return new Response(null, { status: 404 });
  return new Response(request.method === 'HEAD' ? null : text, {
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
