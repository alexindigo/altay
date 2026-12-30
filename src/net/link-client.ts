// Home's end of the link. See sections 8.1, 8.2 and 8.4 of the Home-Facade API.
//
// Nothing is sent before the Facade has shown the pinned key: the connection is made and checked first,
// and only then given to the HTTP client.
import {
  Agent,
  type ClientRequest,
  type IncomingMessage,
  request as httpRequest,
} from 'node:http';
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
import { WAKE_PATH, WAKE_TIMES, WakeReader } from './wake-stream.ts';

/** What the wake signal tells Home. */
export type WakeEvents = {
  /** The Facade has accepted it. */
  opened(): void;
  /** Something has passed, in either direction. */
  passed(): void;
  /** The Facade has something for Home. */
  woken(): void;
};

const CONNECT_MS = 15_000;
/** For small calls, and for the first sign of an answer to `changes`. */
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
 * How long Home may hear nothing: until the answer begins, beside the time to send, and then between two pieces of it. A
 * dead connection must show long before the time for a page is over. The Facade has more work with the other calls.
 */
export function answerDeadline(name: CallName | 'enroll'): number {
  const isQuick = name === 'changes' || name === 'push' || name === 'merge';
  return isQuick ? SHORT_MS : callDeadline(name);
}

/** A line that is slower than 16 kbit/s cannot carry a page in time anyway. */
const SLOWEST_BYTES_PER_MS = 2;

/** On the slowest line. Nobody can see how much of it has arrived. */
export function timeToSend(bytes: number): number {
  return Math.ceil(bytes / SLOWEST_BYTES_PER_MS);
}

const unreachable = (ending: LinkEnding) =>
  new LinkFailure('unreachable', ending);

/** The time was over, and nobody gave the call up. */
const isOver = ({ reason }: AbortSignal) =>
  reason instanceof DOMException && reason.name === 'TimeoutError';

/** Why there is no secure connection. `isOpen`: the other side has accepted one. */
export function connectEnding(
  isOpen: boolean,
  signal: AbortSignal,
  error?: unknown,
): LinkEnding {
  if (signal.aborted && !isOver(signal)) return 'given_up';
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

/** What the Facade says when it does not answer with 200. */
function refusalOf(body: unknown): LinkError | LinkFailure {
  return linkErrorOf(
    body as { error?: unknown } | null,
    processedIn(body),
  ) ?? new LinkFailure('bad_answer');
}

export type Exchange = {
  method: string;
  /** Path below the prefix, with its query. */
  path: string;
  body?: unknown;
  session?: string;
  deadline: number;
  /** For the beginning of the answer, beside the time to send, and between two pieces of it, if shorter. */
  answerWithin?: number;
};

/** One connection to the peer, for requests one after the other. */
export class Connection {
  readonly #peer: LinkPeer;
  readonly #socket: TLSSocket;
  readonly #signal: AbortSignal;
  readonly #agent = new Agent({ keepAlive: true, maxSockets: 1 });
  readonly #stop = () => this.close();
  #isOpen = true;

  private constructor(peer: LinkPeer, socket: TLSSocket, signal: AbortSignal) {
    this.#peer = peer;
    this.#socket = socket;
    this.#signal = signal;
    // There is this one connection, and never another in its place. The HTTP client also asks when it wants to repeat a
    // request by itself, and nobody would catch what is thrown then.
    let isGiven = false;
    this.#agent.createConnection = (_options, done) => {
      if (isGiven || !this.#isOpen) {
        done?.(this.#failure(false), socket);
      }
      isGiven = true;
      return socket;
    };
    socket.on('error', () => {});
    socket.once('close', () => this.#isOpen = false);
    signal.addEventListener('abort', this.#stop, { once: true });
    if (signal.aborted) this.close();
  }

  /** `lookup` finds the address of a name. Otherwise the system does. */
  static async open(
    peer: LinkPeer,
    credential: Credential,
    signal: AbortSignal,
    lookup?: LookupFunction,
  ): Promise<Connection> {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_MS)]);
    const socket = await connectPinned(peer, credential, limit, lookup);
    return new Connection(peer, socket, signal);
  }

  close(): void {
    this.#isOpen = false;
    this.#signal.removeEventListener('abort', this.#stop);
    this.#agent.destroy();
    this.#socket.destroy();
  }

  /** Returns the JSON of a good answer. After a `LinkFailure` the connection is of no use any more. */
  async request(options: Exchange): Promise<unknown> {
    let isLate = false;
    const stop = () => {
      isLate = true;
      this.close();
    };
    const bytes = options.body === undefined
      ? null
      : new TextEncoder().encode(JSON.stringify(options.body));
    const { deadline, answerWithin = deadline } = options;
    const whole = setTimeout(stop, deadline);
    let silence = setTimeout(
      stop,
      answerWithin + timeToSend(bytes?.length ?? 0),
    );
    const heard = () => {
      clearTimeout(silence);
      silence = setTimeout(stop, answerWithin);
    };
    try {
      if (!this.#isOpen) throw this.#failure(false);
      const message = await this.#send(
        options,
        bytes,
        () => this.#failure(isLate),
      );
      heard();
      let body: unknown;
      try {
        body = await readJson(message, MAX_BODY_BYTES, heard);
      } catch (error) {
        const isCut = error instanceof BodyProblem && error.reason === 'broken';
        this.close();
        throw isCut ? this.#failure(isLate) : new LinkFailure('bad_answer');
      }
      if (message.statusCode === 200) return body;
      throw refusalOf(body);
    } finally {
      clearTimeout(whole);
      clearTimeout(silence);
    }
  }

  /**
   * One request that stays open in both directions. `heard` gets what comes, and each time a sign of life goes back.
   * Rejects when it is over, also when nothing came for `silentMs`. Then the connection is of no use any more.
   */
  async listen(
    { path, silentMs, opened, heard }: {
      path: string;
      silentMs: number;
      opened: () => void;
      heard: (text: string) => void;
    },
  ): Promise<never> {
    let isLate = false;
    const failure = () => this.#failure(isLate);
    const stop = () => {
      isLate = true;
      this.close();
    };
    let silence = setTimeout(stop, SHORT_MS);
    try {
      if (!this.#isOpen) throw failure();
      let sign = () => {};
      const message = await this.#begin({ method: 'POST', path }, (request) => {
        request.flushHeaders();
        sign = () => void request.write('\n');
      }, failure);
      if (message.statusCode !== 200) {
        throw refusalOf(await readJson(message, MAX_BODY_BYTES));
      }
      opened();
      const decoder = new TextDecoder();
      for await (const chunk of message) {
        clearTimeout(silence);
        silence = setTimeout(stop, silentMs);
        heard(decoder.decode(chunk, { stream: true }));
        sign();
      }
      throw failure();
    } catch (error) {
      if (error instanceof LinkError || error instanceof LinkFailure) {
        throw error;
      }
      throw error instanceof BodyProblem && error.reason !== 'broken'
        ? new LinkFailure('bad_answer')
        : failure();
    } finally {
      clearTimeout(silence);
      this.close();
    }
  }

  #failure(isLate: boolean): LinkFailure {
    if (isLate || isOver(this.#signal)) return unreachable('no_answer');
    return unreachable(this.#signal.aborted ? 'given_up' : 'broken');
  }

  #send(
    { method, path, session }: Exchange,
    bytes: Uint8Array | null,
    failure: () => LinkFailure,
  ): Promise<IncomingMessage> {
    const headers: Record<string, string | number> = {
      ...(session === undefined ? {} : { [SESSION_HEADER]: session }),
      ...(bytes
        ? {
          'content-type': 'application/json',
          'content-length': bytes.length,
        }
        : {}),
    };
    return this.#begin(
      { method, path, headers },
      (request) => void request.end(bytes ?? undefined),
      failure,
    );
  }

  /** `write` sends the body. Resolves with the beginning of the answer. */
  #begin(
    { method, path, headers }: {
      method: string;
      path: string;
      headers?: Record<string, string | number>;
    },
    write: (request: ClientRequest) => void,
    failure: () => LinkFailure,
  ): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const broken = () => {
        this.#socket.off('close', broken);
        this.close();
        reject(failure());
      };
      // Some answers, such as 101, give neither a response nor an error.
      this.#socket.once('close', broken);
      const request = httpRequest({
        agent: this.#agent,
        method,
        path: LINK_PREFIX + path,
        headers: { host: new URL(this.#peer.url).host, ...headers },
      }, (message) => {
        this.#socket.off('close', broken);
        resolve(message);
      });
      request.on('error', broken);
      write(request);
    });
  }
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
  const deadline = callDeadline('enroll');
  const connection = await Connection.open(
    peer,
    credential,
    AbortSignal.timeout(deadline),
    lookup,
  );
  try {
    const answer = await connection.request({
      method: 'POST',
      path: 'enroll',
      body: { secret, node, protocols: [PROTOCOL] },
      deadline,
    });
    return { node: answerOf(enrollResponse, answer).node, peer };
  } finally {
    connection.close();
  }
}

/** A refusal in an ended session says nothing about the present one. A `LinkFailure` stays true. */
const ifEnded = (present: () => boolean) => (error: unknown): never => {
  if (error instanceof LinkError && !present()) {
    throw new LinkError('hello_needed');
  }
  throw error;
};

type SessionCall = Exclude<CallName, 'hello'>;

/** The calls of one visit. Only one at a time: the next one is made when this one has its answer. */
export interface LinkCalls {
  /** Begins a session. Answers to calls of the session before are no longer accepted. */
  hello(state: State): Promise<HelloResponse>;
  /** Any other call. Throws a `LinkError` for a refusal and a `LinkFailure` without a usable answer. */
  call<Name extends SessionCall>(
    name: Name,
    request: RequestOf<Name>,
  ): Promise<ResponseOf<Name>>;
}

/** The way to one address, for good. Another address needs another client. The session outlives a connection. */
export class LinkClient {
  #session: string | null = null;
  /** Counts the calls of `hello`: only the last one may begin a session. */
  #hellos = 0;

  /** `url` is `null` when Home has no address for the link: then every visit fails. */
  constructor(
    private readonly peer: Omit<LinkPeer, 'url'> & { url: string | null },
    private readonly credential: Credential,
    private readonly lookup?: LookupFunction,
    /** How long the wake signal may be silent. */
    private readonly silentMs = WAKE_TIMES.silentMs,
  ) {
    const { url, pin } = peer;
    if ((url !== null && linkOrigin(url) === null) || !isPin(pin)) {
      throw new LinkFailure('wrong_peer');
    }
  }

  /**
   * Opens a connection, for as long as `work` takes. All its calls go over this one: a line can lose connections that
   * begin beside another one or directly after it.
   */
  async visit<T>(
    work: (calls: LinkCalls) => Promise<T>,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<T> {
    const connection = await this.#open(signal);
    try {
      return await work({
        hello: (state) => this.#hello(connection, state),
        call: (name, request) => this.#call(connection, name, request),
      });
    } finally {
      connection.close();
    }
  }

  /** The wake signal, on a connection of its own. Rejects when it is over. */
  async wake(on: WakeEvents, signal: AbortSignal): Promise<never> {
    const connection = await this.#open(signal);
    const reader = new WakeReader();
    return await connection.listen({
      path: WAKE_PATH,
      silentMs: this.silentMs,
      opened: () => {
        on.passed();
        on.opened();
      },
      heard: (text) => {
        on.passed();
        if (reader.read(text)) on.woken();
      },
    });
  }

  async #open(signal: AbortSignal): Promise<Connection> {
    const { url, pin } = this.peer;
    if (url === null) throw new LinkFailure('no_address');
    const { credential, lookup } = this;
    return await Connection.open({ url, pin }, credential, signal, lookup);
  }

  async #hello(
    connection: Connection,
    state: State,
  ): Promise<HelloResponse> {
    this.#session = null;
    const mine = ++this.#hellos;
    const present = () => this.#hellos === mine;
    const answer = await connection.request({
      method: 'POST',
      path: calls.hello.path,
      body: { protocols: [PROTOCOL], ...state },
      deadline: callDeadline('hello'),
    }).catch(ifEnded(present));
    if (!present()) throw new LinkError('hello_needed');
    const response = answerOf(calls.hello.response, answer);
    this.#session = response.session;
    return response;
  }

  async #call<Name extends SessionCall>(
    connection: Connection,
    name: Name,
    request: RequestOf<Name>,
  ): Promise<ResponseOf<Name>> {
    const session = this.#session;
    if (session === null) throw new LinkError('hello_needed');
    const present = () => this.#session === session;
    const { method, path, response } = calls[name];
    const query = name === 'all'
      ? cursorQuery(request as { cursor?: string })
      : '';
    const answer = await connection.request({
      method,
      path: path + query,
      body: method === 'GET' ? undefined : request,
      session,
      deadline: callDeadline(name),
      answerWithin: answerDeadline(name),
    }).catch(ifEnded(present));
    if (!present()) throw new LinkError('hello_needed');
    return answerOf(response, answer) as ResponseOf<Name>;
  }
}

function cursorQuery({ cursor }: { cursor?: string | null }): string {
  return cursor ? `?${new URLSearchParams({ cursor })}` : '';
}
