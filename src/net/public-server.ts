// HTTPS for apps, on both nodes. The certificate can be replaced while connections are open.
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { Readable } from 'node:stream';
import type { Credential } from './certificate.ts';
import { Connections } from './connections.ts';
import { settled } from './settled.ts';

export type PublicHandler = (
  request: Request,
  info: { remoteAddress: string | undefined },
) => Response | Promise<Response>;

export type PublicServer = {
  port: number;
  /** For new connections. The open ones stay as they are. */
  setCredential(credential: Credential): void;
  /** Lets running requests finish for a moment. A handler that hangs is left behind. */
  close(): Promise<void>;
};

const HANDSHAKE_MS = 10_000;
const HEADERS_MS = 30_000;
const REQUEST_MS = 5 * 60_000;
/** For requests that are running when the server closes, so an accepted write is also answered. */
const FINISH_MS = 5_000;
/** For handlers whose connection was cut then, so they do not find their store closed. */
const LAST_MS = 1_000;
/** Phones and computers of a whole family can share one address, each with several connections. */
export const CONNECTIONS_PER_ADDRESS = 100;

/** `null` when the request does not say a usable host, or its target is not a path. */
export function requestUrl(
  target: string | undefined,
  host: string | undefined,
): URL | null {
  if (!target?.startsWith('/') || !host || !/^[A-Za-z0-9.:[\]-]+$/.test(host)) {
    return null;
  }
  // Joined as text: as a relative address, a target like `//other/x` would change the host.
  return URL.parse(`https://${host}${target}`);
}

function headersOf(message: IncomingMessage): Headers {
  const headers = new Headers();
  for (let i = 0; i < message.rawHeaders.length; i += 2) {
    headers.append(message.rawHeaders[i], message.rawHeaders[i + 1]);
  }
  return headers;
}

function toRequest(message: IncomingMessage, signal: AbortSignal) {
  const url = requestUrl(message.url, message.headers.host);
  if (!url) return null;
  const method = message.method ?? 'GET';
  const empty = method === 'GET' || method === 'HEAD' ||
    message.headers['content-length'] === '0' ||
    message.headers['content-length'] === undefined &&
      message.headers['transfer-encoding'] === undefined;
  try {
    return new Request(url, {
      method,
      headers: headersOf(message),
      signal,
      body: empty
        ? undefined
        : Readable.toWeb(message) as ReadableStream<Uint8Array>,
    });
  } catch {
    return null; // A method that is never allowed, such as TRACE.
  }
}

/** Ends the answer, and waits until it has left or the connection is gone. */
async function endResponse(target: ServerResponse): Promise<void> {
  if (target.destroyed) return;
  await new Promise<void>((resolve) => {
    target.once('finish', () => resolve());
    target.once('close', () => resolve());
    target.end();
  });
}

async function writeResponse(
  target: ServerResponse,
  response: Response,
  signal: AbortSignal,
): Promise<void> {
  target.statusCode = response.status;
  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') target.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) target.setHeader('set-cookie', cookies);
  // What the handler did not read is not a next request.
  if (!target.req.complete) target.setHeader('connection', 'close');
  if (target.req.method === 'HEAD' || !response.body) {
    await response.body?.cancel();
    return await endResponse(target);
  }
  const reader = response.body.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) return;
      if (done) break;
      if (!target.write(Buffer.from(value))) {
        await once(target, 'drain', { signal });
      }
    }
    await endResponse(target);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

export async function startPublicServer(options: {
  hostname: string;
  port: number;
  /** Without one, connections fail until `setCredential`. */
  credential: Credential | null;
  handler: PublicHandler;
  /** Told about failures of the handler. The app only gets a 500. */
  report?: (error: unknown) => void;
  /** More connections from one address are refused. */
  perAddress?: number;
  /** How long `close` lets running requests finish. */
  finishMs?: number;
}): Promise<PublicServer> {
  const { perAddress = CONNECTIONS_PER_ADDRESS, finishMs = FINISH_MS } =
    options;
  const sockets = new Set<Socket>();
  const connections = new Connections<Socket>();
  const active = new Set<Promise<void>>();
  const closing = new AbortController();

  async function serve(message: IncomingMessage, target: ServerResponse) {
    const gone = new AbortController();
    target.once('close', () => gone.abort());
    const signal = AbortSignal.any([gone.signal, closing.signal]);
    try {
      const request = toRequest(message, signal);
      const response = request
        ? await options.handler(request, {
          remoteAddress: message.socket.remoteAddress,
        })
        : new Response(null, { status: 400 });
      await writeResponse(target, response, signal);
    } catch (error) {
      if (!signal.aborted) options.report?.(error);
      if (target.headersSent) target.destroy();
      else {
        target.writeHead(500, { connection: 'close' });
        await endResponse(target);
      }
    }
  }

  const versions = { minVersion: 'TLSv1.2' } as const;
  const server = createServer({
    ...versions,
    ...options.credential,
    handshakeTimeout: HANDSHAKE_MS,
    headersTimeout: HEADERS_MS,
    requestTimeout: REQUEST_MS,
  }, (message, target) => {
    const work = serve(message, target).catch(() => {
      target.destroy();
    });
    active.add(work);
    void work.finally(() => active.delete(work));
  });
  server.on('connection', (socket: Socket) => {
    const address = socket.remoteAddress;
    if (connections.count(address) >= perAddress) {
      socket.destroy();
      return;
    }
    connections.enter(socket, address);
    sockets.add(socket);
    socket.once('close', () => {
      connections.leave(socket);
      sockets.delete(socket);
    });
  });
  server.on('tlsClientError', (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, options.hostname, () => {
      server.off('error', reject);
      resolve();
    });
  });

  let closed: Promise<void> | undefined;
  return {
    port: (server.address() as AddressInfo).port,
    setCredential: (credential) =>
      server.setSecureContext({ ...versions, ...credential }),
    close: () =>
      closed ??= (async () => {
        const stopped = new Promise<void>((resolve) =>
          server.close(() => resolve())
        );
        server.closeIdleConnections();
        await settled(active, finishMs);
        closing.abort();
        for (const socket of sockets) socket.destroy();
        await settled(active, LAST_MS);
        await stopped;
      })(),
  };
}
