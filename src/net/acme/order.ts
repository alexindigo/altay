// One certificate, from the account to the chain (RFC 8555, section 7).
import { checkChain, createRequest } from './chain.ts';
import type { Answer } from '../challenge-server.ts';
import { answerUntil, retryAt } from './policy.ts';
import {
  AcmeProblem,
  type AcmeWire,
  base64url,
  isToken,
  type Json,
  json,
  problemCode,
  record,
  type Reply,
  retryHeader,
  type Signer,
} from './wire.ts';

const SHORTEST_WAIT = 1000;
/** A longer wait is not spent inside an attempt. */
const LONGEST_INLINE_WAIT = 60_000;
const ATTEMPT_MS = 10 * 60_000;
/** States of an order after which the authority has no question any more. */
const ANSWERED = new Set<unknown>(['ready', 'processing', 'valid']);

export type OrderOptions = {
  wire: AcmeWire;
  signer: Signer;
  name: string;
  /** PKCS#8 PEM of the certificate's key. */
  key: string;
  /** Addresses that an earlier attempt has stored. */
  account: string | null;
  order: string | null;
  /**
   * Called, and on disk, before it is used. `answer` is given on port 80 from then on. It belongs to the
   * order and not to this attempt: the authority may look at it long after the attempt.
   */
  save(
    change: { account?: string; order?: string; answer?: Answer | null },
  ): void;
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  signal: AbortSignal;
};

/** True for a failure after which the same order cannot succeed any more. */
export class OrderEnded extends AcmeProblem {
  override name = 'OrderEnded';
}

export async function obtainChain(options: OrderOptions): Promise<string> {
  const { wire, signer, name, signal } = options;
  const account = options.account ?? await register(options);
  const post = (url: string, payload?: object) =>
    wire.post(url, signer, account, payload, signal);
  const order = options.order ?? await createOrder(options, post);
  const end = options.now() + ATTEMPT_MS;
  let asked = false;
  const done = () => options.save({ answer: null });

  const pause = async (...replies: Reply[]) => {
    const now = options.now();
    const until = Math.max(
      now + SHORTEST_WAIT,
      ...replies.map(({ headers }) => retryAt(retryHeader(headers), now) ?? 0),
    );
    if (until - now > LONGEST_INLINE_WAIT) {
      throw new AcmeProblem(
        'server',
        0,
        String(Math.ceil((until - now) / 1000)),
      );
    }
    if (until > end) throw new AcmeProblem('timeout');
    await options.sleep(until - now, signal);
  };

  for (;;) {
    const reply = await readOrder(() => post(order));
    const state = json(reply);
    requireName(state.identifiers, name);
    if (ANSWERED.has(state.status)) done();
    switch (state.status) {
      case 'pending': {
        const answer = await post(onlyAuthorization(wire, state));
        const authorization = json(answer);
        requireName([authorization.identifier], name);
        if (authorization.status === 'pending') {
          const challenge = httpChallenge(authorization);
          const { token } = challenge;
          options.save({
            answer: {
              token,
              authorization: `${token}.${signer.thumbprint}`,
              until: answerUntil(authorization.expires, options.now()),
            },
          });
          if (!asked && challenge.status === 'pending') {
            await post(wire.resource(challenge.url), {});
            asked = true;
          }
        } else if (authorization.status !== 'valid') {
          throw new OrderEnded(challengeProblem(authorization));
        } else done();
        await pause(reply, answer);
        break;
      }
      case 'ready': {
        const csr = base64url(await createRequest(name, options.key));
        await pause(await post(wire.resource(state.finalize), { csr }));
        break;
      }
      case 'processing':
        await pause(reply);
        break;
      case 'valid': {
        const { text } = await post(wire.resource(state.certificate));
        try {
          checkChain(text, name, options.key, options.now());
        } catch {
          throw new OrderEnded('invalidChain');
        }
        return text;
      }
      case 'invalid':
        throw new OrderEnded(await invalidOrderProblem(wire, state, post));
      default:
        throw new AcmeProblem('invalidResponse');
    }
  }
}

type Post = (url: string, payload?: object) => Promise<Reply>;

/** Gives the existing account when the authority knows the key. */
async function register(options: OrderOptions): Promise<string> {
  const { wire, signer, signal } = options;
  const { newAccount } = await wire.directory(signal);
  const reply = await wire.post(
    newAccount,
    signer,
    null,
    { termsOfServiceAgreed: true },
    signal,
  );
  if (json(reply).status !== 'valid') throw new AcmeProblem('unauthorized');
  const account = wire.resource(reply.headers.get('location'));
  options.save({ account });
  return account;
}

async function createOrder(options: OrderOptions, post: Post) {
  const { newOrder } = await options.wire.directory(options.signal);
  const reply = await post(newOrder, {
    identifiers: [{ type: 'dns', value: options.name }],
  });
  const order = options.wire.resource(reply.headers.get('location'));
  options.save({ order });
  return order;
}

/** An order that the authority no longer knows, or not for this account, is of no use. */
async function readOrder(read: () => Promise<Reply>): Promise<Reply> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof AcmeProblem && [403, 404].includes(error.status)) {
      throw new OrderEnded(error.code, error.status, error.retry);
    }
    throw error;
  }
}

function requireName(identifiers: unknown, name: string): void {
  const [one, ...more] = Array.isArray(identifiers) ? identifiers : [];
  const { type, value } = record(one);
  if (more.length || type !== 'dns' || value !== name) {
    throw new AcmeProblem('invalidResponse');
  }
}

function onlyAuthorization(wire: AcmeWire, { authorizations }: Json): string {
  if (!Array.isArray(authorizations) || authorizations.length !== 1) {
    throw new AcmeProblem('invalidResponse');
  }
  return wire.resource(authorizations[0]);
}

const httpChallenges = ({ challenges }: Json) =>
  (Array.isArray(challenges) ? challenges : []).map(record)
    .filter(({ type }) => type === 'http-01');

function httpChallenge(authorization: Json) {
  const [challenge] = httpChallenges(authorization);
  if (!challenge || !isToken(challenge.token)) {
    throw new AcmeProblem('invalidResponse');
  }
  const { token, url, status } = challenge;
  return { token, url, status };
}

/** Why the authority did not accept the answer, for example `dns` or `connection`. */
export function challengeProblem(authorization: Json): string {
  for (const { error } of httpChallenges(authorization)) {
    if (error) return problemCode(record(error).type);
  }
  return 'incorrectResponse';
}

async function invalidOrderProblem(
  wire: AcmeWire,
  order: Json,
  post: Post,
): Promise<string> {
  if (order.error) return problemCode(record(order.error).type);
  try {
    return challengeProblem(json(await post(onlyAuthorization(wire, order))));
  } catch {
    return 'incorrectResponse'; // The reason would be nice to have, no more.
  }
}
