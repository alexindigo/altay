// The answers that end a link call. See the table in section 8.4 of the Home-Facade API, and 8.2.
import type { Cut } from '#altay/contract/ids.ts';

const statuses = {
  bad_secret: 403,
  paired: 409,
  unauthorized: 401,
  version_unsupported: 426,
  hello_needed: 409,
  wrong_cut: 409,
  full_needed: 409,
  storage_full: 507,
  bad_request: 400,
  /** The Facade failed in a way it did not expect. */
  internal: 500,
} as const;

export type LinkErrorCode = keyof typeof statuses;

const messages: Record<LinkErrorCode, string> = {
  bad_secret: 'the pairing code is wrong, expired or used up',
  paired: 'already paired',
  unauthorized: 'this certificate is not paired',
  version_unsupported: 'no common protocol version',
  hello_needed: 'the session has ended',
  wrong_cut: 'the page does not continue the log',
  full_needed: 'a full exchange is needed',
  storage_full: 'no space left',
  bad_request: 'the request is not valid',
  internal: 'internal error',
};

/** An answer of the Facade. Never holds content, names or secrets. */
export class LinkError extends Error {
  override name = 'LinkError';
  constructor(readonly code: LinkErrorCode, readonly processed?: Cut) {
    super(messages[code]);
  }
  get status(): number {
    return statuses[this.code];
  }
}

const isCode = (value: unknown): value is LinkErrorCode =>
  typeof value === 'string' && Object.hasOwn(statuses, value);

/** `body` is `null` when it was not JSON. */
export function linkErrorOf(
  body: { error?: unknown } | null,
  processed: Cut | undefined,
): LinkError | null {
  return body && isCode(body.error)
    ? new LinkError(body.error, processed)
    : null;
}

export type LinkFailureReason =
  /** Another server answers: it shows another key than the pinned one. Nothing was sent to it. */
  | 'wrong_peer'
  /** No connection, or it broke, or it took too long. Try again later. */
  | 'unreachable'
  /** Home has no address for the link yet, only the public name. */
  | 'no_address'
  /** The answer is not what the protocol says. */
  | 'bad_answer';

/** How far a call came that got no answer. For the log, so that whoever reads it knows where to look. */
const endings = {
  no_address_found: 'the address of this name was not found',
  no_connection: 'no connection could be made',
  refused: 'the connection was refused',
  silent: 'a connection was made, but nothing came back on it',
  broken: 'the connection broke',
  no_answer: 'the call was sent, but no answer came',
  given_up: 'Home gave the call up',
} as const;

export type LinkEnding = keyof typeof endings;

const failures: Record<LinkFailureReason, string> = {
  wrong_peer: 'another server answered',
  unreachable: 'no answer came',
  no_address: 'Home has no address for the link',
  bad_answer: 'the answer made no sense',
};

/** The call got no usable answer. It may or may not have had an effect. Its message is made of fixed words. */
export class LinkFailure extends Error {
  override name = 'LinkFailure';
  constructor(readonly reason: LinkFailureReason, ending?: LinkEnding) {
    super(ending === undefined ? failures[reason] : endings[ending]);
  }
}
