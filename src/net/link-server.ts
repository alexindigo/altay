// The Facade's end of the link. See sections 8.1, 8.2 and 8.4 of the Home-Facade API.
//
// Order of checks for every request: the key of the connection, then the path, and only then the body and the
// session. A client that is not the paired Home can reach `enroll` and nothing else. The body is read also without a
// session, because Home goes on with `hello` on the same connection.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import type { State } from '#altay/contract/revision.ts';
import { BodyProblem, readWithin } from './body.ts';
import { type Credential, peerPin } from './certificate.ts';
import { Connections } from './connections.ts';
import {
  callFor,
  type CallName,
  calls,
  enrollRequest,
  type HelloAnswer,
  LINK_PREFIX,
  MAX_BODY_BYTES,
  MAX_ENROLL_BYTES,
  PROTOCOL,
  type RequestOf,
  type ResponseOf,
  SESSION_HEADER,
} from './link-calls.ts';
import { LinkError } from './link-error.ts';
import { type Pairing, requireProtocol } from './pairing.ts';
import { type LinkSession, Sessions } from './sessions.ts';
import { BadShape } from './shape.ts';
import {
  type Listen,
  WAKE_PATH,
  WakeStream,
  type WakeTimes,
} from './wake-stream.ts';

export type LinkCall = {
  /** Aborted when the session ends, the connection closes or the server stops. */
  signal: AbortSignal;
  /** False once the session has ended. A handler that waited must check it before it changes anything. */
  current(): boolean;
};

type Handler<Request, Response> = (
  request: Request,
  call: LinkCall,
) => Response | Promise<Response>;

/** What the Facade does for Home. A handler refuses with a `LinkError`. */
export type LinkHandlers =
  & { hello: Handler<State, HelloAnswer> }
  & {
    [Name in Exclude<CallName, 'hello'>]: Handler<
      RequestOf<Name>,
      ResponseOf<Name>
    >;
  };

export type LinkServerOptions = {
  hostname: string;
  port: number;
  credential: Credential;
  pairing: Pairing;
  handlers: LinkHandlers;
  /** Told when Home opens the wake signal, with what makes Home come. */
  listen: Listen;
  wakeTimes?: WakeTimes;
  /** Told about failures that no `LinkError` explains. */
  report?: (call: string, error: unknown) => void;
};

export type LinkServer = {
  port: number;
  /** After unpairing, with the wake signal. Also happens when the server closes. */
  endSession(): void;
  /** Resolves when every handler has returned. */
  close(): Promise<void>;
};

const HANDSHAKE_MS = 10_000;
/**
 * Connections that have not shown the key of the paired Home. When there are more, the oldest are cut,
 * not the new one refused: so nobody can keep Home out by holding connections.
 */
export const STRANGERS_PER_ADDRESS = 8;
export const MAX_STRANGERS = 32;
const HEADERS_MS = 10_000;
const REQUEST_MS = 5 * 60_000;
/** Between two calls of one visit. Home can be busy with a large page. */
const BETWEEN_MS = 60_000;
const ENROLL_MS = 10_000;

type Target = { path: string; query: string | null };

/** The part after the prefix, exactly as sent: nothing is decoded or tidied up. */
export function linkTarget(url: string | undefined): Target | null {
  if (!url?.startsWith(LINK_PREFIX)) return null;
  const [path, ...query] = url.slice(LINK_PREFIX.length).split('?');
  return { path, query: query.length ? query.join('?') : null };
}

/** GET calls have their input in the query: only `cursor`, for `all`. */
export function queryInput(name: CallName, query: string | null): unknown {
  return name === 'all'
    ? { cursor: new URLSearchParams(query ?? '').get('cursor') }
    : {};
}

const socketKey = ({ remoteAddress, remotePort }: Socket) =>
  `${remoteAddress} ${remotePort}`;

function toLinkError(error: unknown): LinkError {
  if (error instanceof LinkError) return error;
  return new LinkError(
    error instanceof BodyProblem || error instanceof BadShape
      ? 'bad_request'
      : 'internal',
  );
}

function send(
  request: IncomingMessage,
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  if (response.destroyed) return;
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': bytes.length,
    'cache-control': 'no-store',
    // The rest of a body that nobody has read would be taken for the next request.
    ...(request.complete ? {} : { connection: 'close' }),
  });
  response.end(bytes);
}

export async function startLinkServer(
  options: LinkServerOptions,
): Promise<LinkServer> {
  const { pairing, handlers } = options;
  const sessions = new Sessions();
  /** By address and port, which the TLS connection on top of a socket also has. */
  const sockets = new Map<string, Socket>();
  const strangers = new Connections<string>();
  const wake = new WakeStream(options.listen, options.wakeTimes);
  const active = new Set<Promise<void>>();
  const closing = new AbortController();

  async function enroll(pin: string, request: IncomingMessage) {
    // Decided before anything of the request is read.
    if (pairing.peer() && !pairing.isPeer(pin)) throw new LinkError('paired');
    const body = await readWithin(ENROLL_MS, request, MAX_ENROLL_BYTES);
    return pairing.enroll(pin, enrollRequest(body));
  }

  async function run<Name extends CallName>(
    name: Name,
    pin: string,
    session: LinkSession,
    input: RequestOf<Name>,
    gone: AbortSignal,
  ): Promise<ResponseOf<Name>> {
    const current = () => sessions.isPresent(session) && pairing.isPeer(pin);
    const handler = handlers[name] as unknown as Handler<
      RequestOf<Name>,
      ResponseOf<Name>
    >;
    const signal = AbortSignal.any([session.signal, gone, closing.signal]);
    // Neither an answer nor a refusal may reach a Home whose session has ended.
    const requireCurrent = () => {
      if (!pairing.isPeer(pin)) throw new LinkError('unauthorized');
      if (!sessions.isPresent(session)) throw new LinkError('hello_needed');
    };
    let result: ResponseOf<Name>;
    try {
      result = await handler(input, { signal, current });
    } catch (error) {
      const expected = error instanceof LinkError || error === signal.reason;
      if (!current() && !expected) options.report?.(name, error);
      requireCurrent();
      throw error;
    }
    requireCurrent();
    return result;
  }

  async function hello(pin: string, body: unknown, gone: AbortSignal) {
    const { protocols, ...state } = calls.hello.request(body);
    pairing.finish();
    const session = sessions.begin(pin);
    try {
      requireProtocol(protocols);
      const answer = await run(
        'hello',
        pin,
        session,
        state as RequestOf<'hello'>,
        gone,
      );
      return { ...answer, protocol: PROTOCOL, session: session.id };
    } catch (error) {
      if (sessions.isPresent(session)) sessions.end();
      throw error;
    }
  }

  /** `null`: everything was said already. */
  async function answer(
    request: IncomingMessage,
    response: ServerResponse,
    gone: AbortSignal,
  ): Promise<object | null> {
    const socket = request.socket as TLSSocket;
    const pin = peerPin(socket.getPeerCertificate()?.raw);
    if (!pin || closing.signal.aborted) throw new LinkError('unauthorized');
    const target = linkTarget(request.url);
    if (
      request.method === 'POST' && target?.path === 'enroll' &&
      target.query === null
    ) return await enroll(pin, request);
    if (!pairing.isPeer(pin)) throw new LinkError('unauthorized');
    if (
      request.method === 'POST' && target?.path === WAKE_PATH &&
      target.query === null
    ) {
      await wake.open(request, response, () => pairing.isPeer(pin));
      return null;
    }

    const name = target && callFor(request.method ?? '', target.path);
    if (!name) throw new LinkError('bad_request');
    const id = request.headers[SESSION_HEADER];
    const find = () => sessions.find(typeof id === 'string' ? id : '', pin);

    const body = calls[name].method === 'GET'
      ? queryInput(name, target.query)
      : await readWithin(REQUEST_MS, request, MAX_BODY_BYTES);
    // Reading takes time, in which the peer may be unpaired or say `hello` again.
    if (!pairing.isPeer(pin)) throw new LinkError('unauthorized');
    if (name === 'hello') return await hello(pin, body, gone);
    const input = calls[name].request(body);
    const session = find();
    if (!session) throw new LinkError('hello_needed');
    return await run(name, pin, session, input, gone);
  }

  async function serve(request: IncomingMessage, response: ServerResponse) {
    const gone = new AbortController();
    // A request that is still arriving must not hold up `close`.
    const interrupt = () => {
      if (!request.complete) request.destroy();
    };
    closing.signal.addEventListener('abort', interrupt, { once: true });
    response.once('close', () => gone.abort());
    try {
      const body = await answer(request, response, gone.signal);
      if (body !== null) send(request, response, 200, body);
    } catch (error) {
      const refusal = toLinkError(error);
      if (refusal.code === 'internal') {
        options.report?.(linkTarget(request.url)?.path ?? '', error);
      }
      send(request, response, refusal.status, {
        error: refusal.code,
        message: refusal.message,
        ...(refusal.processed === undefined
          ? {}
          : { processed: refusal.processed }),
      });
    } finally {
      closing.signal.removeEventListener('abort', interrupt);
    }
  }

  const server = createServer({
    ...options.credential,
    requestCert: true,
    // Any certificate may connect. `answer` decides by its key.
    rejectUnauthorized: false,
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.3',
    handshakeTimeout: HANDSHAKE_MS,
    headersTimeout: HEADERS_MS,
    // It would also end the wake signal. `readWithin` limits all other requests.
    requestTimeout: 0,
    keepAliveTimeout: BETWEEN_MS,
  }, (request, response) => {
    const work = serve(request, response).catch(() => {
      response.destroy();
    });
    active.add(work);
    void work.finally(() => active.delete(work));
  });
  server.on('connection', (socket: Socket) => {
    const key = socketKey(socket);
    const address = socket.remoteAddress;
    sockets.set(key, socket);
    strangers.enter(key, address);
    socket.once('close', () => {
      if (sockets.get(key) !== socket) return; // The port is already in use again.
      sockets.delete(key);
      strangers.leave(key);
    });
    const oldest = strangers.excess(address, {
      perAddress: STRANGERS_PER_ADDRESS,
      total: MAX_STRANGERS,
    });
    if (oldest !== undefined) {
      strangers.leave(oldest);
      sockets.get(oldest)?.destroy();
    }
  });
  server.on('secureConnection', (socket) => {
    const pin = peerPin(socket.getPeerCertificate()?.raw);
    if (pin && pairing.isPeer(pin)) strangers.leave(socketKey(socket));
  });
  // A failed handshake is not our failure, and strangers must not fill a log.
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
    endSession: () => {
      sessions.end();
      wake.end();
    },
    close: () =>
      closed ??= (async () => {
        closing.abort();
        sessions.end();
        wake.end();
        const stopped = new Promise<void>((resolve) =>
          server.close(() => resolve())
        );
        await Promise.all(active);
        for (const socket of sockets.values()) socket.destroy();
        await stopped;
      })(),
  };
}
