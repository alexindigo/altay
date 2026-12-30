// Home's end of the link. See sections 8.1, 8.2 and 8.4 of the Home-Facade API.
//
// Nothing is sent before the Facade has shown the pinned key: the connection is made and checked first,
// and only then given to the HTTP client.
import { type IncomingMessage, request as httpRequest } from 'node:http';
import { isIP, type LookupFunction } from 'node:net';
import { connect, type TLSSocket } from 'node:tls';
import type { Cut, Id } from '#altay/contract/ids.ts';
import type { State } from '#altay/contract/revision.ts';
import { BodyProblem, readJson } from './body.ts';
import { type Credential, peerPin, samePin } from './certificate.ts';
import {
  type CallName,
  calls,
  enrollResponse,
  type HelloResponse,
  LINK_PREFIX,
  MAX_BODY_BYTES,
  position,
  PROTOCOL,
  type RequestOf,
  type ResponseOf,
  SESSION_HEADER,
} from './link-calls.ts';
import {
  type LinkEnding,
  LinkError,
  linkErrorOf,
  LinkFailure,
} from './link-error.ts';
import { placeOf } from './link-address.ts';
import { isPin, linkOrigin, type LinkPeer } from './pairing-code.ts';
import { nullable, object } from './shape.ts';

const CONNECT_MS = 15_000;
/** For small calls, and for the first sign of an answer beyond `wait` in `changes`. */
const SHORT_MS = 30_000;
/** For calls that carry a whole page, on a slow line. */
const LONG_MS = 5 * 60_000;

/** How long a call may take, by its size. */
export function callDeadline(name: CallName | 'enroll'): number {
  switch (name) {
    case 'changes':
    case 'push':
    case 'all':
    case 'merge':
    case 'resume':
      return LONG_MS;
    default:
      return SHORT_MS;
  }
}

/**
 * How long the Facade may take to begin its answer. `changes` waits for hours in a row, one call after
 * the other, so a dead connection must show long before the time for a whole page is over.
 */
export function answerDeadline(name: CallName | 'enroll', wait = 0): number {
  return name === 'changes' ? wait * 1000 + SHORT_MS : callDeadline(name);
}

const unreachable = (ending: LinkEnding) =>
  new LinkFailure('unreachable', ending);

/** The time was over, and nobody gave the call up. */
const isLate = ({ reason }: AbortSignal) =>
  reason instanceof DOMException && reason.name === 'TimeoutError';

/** Why there is no secure connection. `isOpen`: the other side has accepted one. */
export function connectEnding(
  isOpen: boolean,
  signal: AbortSignal,
  error?: unknown,
): LinkEnding {
  if (signal.aborted && !isLate(signal)) return 'given_up';
  if (isOpen) return signal.aborted ? 'silent' : 'broken';
  const { code } = (error ?? {}) as { code?: unknown };
  if (code === 'ECONNREFUSED') return 'refused';
  return code === 'ENOTFOUND' || code === 'EAI_AGAIN'
    ? 'no_address_found'
    : 'no_connection';
}

/** Connects, and returns the connection only if the peer owns the pinned key. */
export function connectPinned(
  peer: LinkPeer,
  credential: Credential,
  signal: AbortSignal,
  lookup?: LookupFunction,
): Promise<TLSSocket> {
  const { address: host, port } = placeOf(peer.url);
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      return reject(unreachable(connectEnding(false, signal)));
    }
    let isOpen = false;
    const socket = connect({
      host,
      port,
      ...(isIP(host) ? {} : { servername: host }),
      ...(lookup ? { lookup } : {}),
      ...credential,
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      // Nobody has signed the certificate. The pin below takes the place of that check.
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
    });
    socket.setNoDelay(true);
    const settle = (error: LinkFailure | null) => {
      signal.removeEventListener('abort', broken);
      socket.off('error', broken);
      socket.off('close', broken);
      if (error) {
        socket.on('error', () => {});
        socket.destroy();
        reject(error);
      } else resolve(socket);
    };
    const broken = (error?: unknown) =>
      settle(unreachable(connectEnding(isOpen, signal, error)));
    signal.addEventListener('abort', broken, { once: true });
    socket.on('error', broken);
    socket.on('close', broken);
    socket.once('connect', () => isOpen = true);
    socket.once('secureConnect', () => {
      const pin = peerPin(socket.getPeerCertificate()?.raw);
      settle(
        pin && samePin(pin, peer.pin) ? null : new LinkFailure('wrong_peer'),
      );
    });
  });
}

const processedOf = object({ processed: nullable(position) });

function processedIn(body: unknown): Cut | undefined {
  try {
    return processedOf(body).processed;
  } catch {
    return undefined;
  }
}

export type Exchange = {
  method: string;
  /** Path below the prefix, with its query. */
  path: string;
  body?: unknown;
  session?: string;
  deadline: number;
  /** For the beginning of the answer, if shorter. */
  answerWithin?: number;
  signal?: AbortSignal;
  /** Finds the address of a name. Otherwise the system does. */
  lookup?: LookupFunction;
};

/** One request on its own connection. Returns the JSON of a good answer. */
export async function exchange(
  peer: LinkPeer,
  credential: Credential,
  options: Exchange,
): Promise<unknown> {
  const limit = AbortSignal.timeout(options.deadline);
  const signal = options.signal
    ? AbortSignal.any([options.signal, limit])
    : limit;
  const socket = await connectPinned(
    peer,
    credential,
    AbortSignal.any([signal, AbortSignal.timeout(CONNECT_MS)]),
    options.lookup,
  );
  const stop = () => socket.destroy();
  signal.addEventListener('abort', stop, { once: true });
  let isOverdue = false;
  const timer = setTimeout(() => {
    isOverdue = true;
    stop();
  }, options.answerWithin ?? options.deadline);
  const broken = () =>
    unreachable(
      isOverdue || isLate(signal)
        ? 'no_answer'
        : signal.aborted
        ? 'given_up'
        : 'broken',
    );
  try {
    if (signal.aborted) throw broken();
    const message = await send(peer, socket, options, broken);
    clearTimeout(timer);
    let body: unknown;
    try {
      body = await readJson(message, MAX_BODY_BYTES);
    } catch (error) {
      const isCut = error instanceof BodyProblem && error.reason === 'broken';
      throw signal.aborted || isCut ? broken() : new LinkFailure('bad_answer');
    }
    if (message.statusCode === 200) return body;
    throw linkErrorOf(
      body as { error?: unknown } | null,
      processedIn(body),
    ) ?? new LinkFailure('bad_answer');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    socket.destroy();
  }
}

function send(
  peer: LinkPeer,
  socket: TLSSocket,
  { method, path, body, session }: Exchange,
  failure: () => LinkFailure,
): Promise<IncomingMessage> {
  const bytes = body === undefined
    ? null
    : new TextEncoder().encode(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      createConnection: () => socket,
      method,
      path: LINK_PREFIX + path,
      headers: {
        host: new URL(peer.url).host,
        connection: 'close',
        ...(session === undefined ? {} : { [SESSION_HEADER]: session }),
        ...(bytes
          ? {
            'content-type': 'application/json',
            'content-length': bytes.length,
          }
          : {}),
      },
    }, resolve);
    const broken = () => reject(failure());
    request.on('error', broken);
    // Some answers, such as 101, give neither a response nor an error.
    socket.once('close', broken);
    request.end(bytes ?? undefined);
  });
}

function answerOf<T>(shape: (value: unknown) => T, value: unknown): T {
  try {
    return shape(value);
  } catch {
    throw new LinkFailure('bad_answer');
  }
}

/**
 * Uses the secret of a pairing code at the address that the admin has entered. Home stores the result, and may repeat the
 * call until its first `hello`.
 */
export async function enroll(
  { url, pin, secret }: LinkPeer & { secret: string },
  credential: Credential,
  node: Id,
  lookup?: LookupFunction,
): Promise<{ node: Id; peer: LinkPeer }> {
  const peer = { url, pin };
  const answer = await exchange(peer, credential, {
    method: 'POST',
    path: 'enroll',
    body: { secret, node, protocols: [PROTOCOL] },
    deadline: callDeadline('enroll'),
    lookup,
  });
  return { node: answerOf(enrollResponse, answer).node, peer };
}

/** A refusal in an ended session says nothing about the present one. A `LinkFailure` stays true. */
const ifEnded = (present: () => boolean) => (error: unknown): never => {
  if (error instanceof LinkError && !present()) {
    throw new LinkError('hello_needed');
  }
  throw error;
};

type SessionCall = Exclude<CallName, 'hello'>;

/** The way to one address, for good. Another address needs another client. */
export class LinkClient {
  #session: string | null = null;
  /** Counts the calls of `hello`: only the last one may begin a session. */
  #hellos = 0;

  /** `url` is `null` when Home has no address for the link: then every call fails. */
  constructor(
    private readonly peer: Omit<LinkPeer, 'url'> & { url: string | null },
    private readonly credential: Credential,
    private readonly lookup?: LookupFunction,
  ) {
    const { url, pin } = peer;
    if ((url !== null && linkOrigin(url) === null) || !isPin(pin)) {
      throw new LinkFailure('wrong_peer');
    }
  }

  /** Begins a session. Answers to calls of the session before are no longer accepted. */
  async hello(state: State, signal?: AbortSignal): Promise<HelloResponse> {
    this.#session = null;
    const mine = ++this.#hellos;
    const present = () => this.#hellos === mine;
    const answer = await this.#exchange({
      method: 'POST',
      path: calls.hello.path,
      body: { protocols: [PROTOCOL], ...state },
      deadline: callDeadline('hello'),
      signal,
    }).catch(ifEnded(present));
    if (!present()) throw new LinkError('hello_needed');
    const response = answerOf(calls.hello.response, answer);
    this.#session = response.session;
    return response;
  }

  /** Any other call. Throws a `LinkError` for a refusal and a `LinkFailure` without a usable answer. */
  async call<Name extends SessionCall>(
    name: Name,
    request: RequestOf<Name>,
    signal?: AbortSignal,
  ): Promise<ResponseOf<Name>> {
    const session = this.#session;
    if (session === null) throw new LinkError('hello_needed');
    const present = () => this.#session === session;
    const { method, path, response } = calls[name];
    const query = name === 'all'
      ? cursorQuery(request as { cursor?: string })
      : '';
    const answer = await this.#exchange({
      method,
      path: path + query,
      body: method === 'GET' ? undefined : request,
      session,
      deadline: callDeadline(name),
      answerWithin: answerDeadline(name, (request as { wait?: number }).wait),
      signal,
    }).catch(ifEnded(present));
    if (!present()) throw new LinkError('hello_needed');
    return answerOf(response, answer) as ResponseOf<Name>;
  }

  async #exchange(options: Exchange): Promise<unknown> {
    const { url, pin } = this.peer;
    if (url === null) throw new LinkFailure('no_address');
    const { credential, lookup } = this;
    return await exchange({ url, pin }, credential, { ...options, lookup });
  }
}

function cursorQuery({ cursor }: { cursor?: string | null }): string {
  return cursor ? `?${new URLSearchParams({ cursor })}` : '';
}
