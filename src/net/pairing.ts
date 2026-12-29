// The Facade's side of pairing: one secret, one Home. See section 8.2 of the Home-Facade API.
//
// Every method reads, decides and writes without waiting in between, so calls that arrive together
// cannot use a secret twice or get more tries.
import { createHash } from 'node:crypto';
import type { Id } from '#altay/contract/ids.ts';
import { samePin } from './certificate.ts';
import {
  type EnrollRequest,
  type EnrollResponse,
  PROTOCOL,
} from './link-calls.ts';
import { LinkError } from './link-error.ts';
import { randomBytes, toBase32 } from '#altay/crypto/bytes.ts';

export const SECRET_LIFETIME = 15 * 60 * 1000;
export const MAX_WRONG_TRIES = 10;

export type PairingState = {
  /** Only the hash of the secret is kept. */
  secret: { hash: string; expires: number; wrong: number } | null;
  peer: { pin: string; node: Id } | null;
};

/** `write` returns when the state is on disk. */
export interface PairingStore {
  read(): PairingState;
  write(state: PairingState): void;
}

export const hashSecret = (secret: string) =>
  createHash('sha256').update(secret).digest('base64');

export class Pairing {
  constructor(
    private readonly store: PairingStore,
    /** The Facade's own ID. */
    private readonly node: Id,
    private readonly now: () => number = Date.now,
    /** Told once about each new Home, when it is stored. */
    private readonly onPaired: () => void = () => {},
  ) {}

  /** A new secret. It replaces the one before. Throws `paired` while a Home is paired. */
  createSecret(): string {
    const { peer } = this.store.read();
    if (peer) throw new LinkError('paired');
    const secret = toBase32(randomBytes(20));
    this.store.write({
      peer: null,
      secret: {
        hash: hashSecret(secret),
        expires: this.now() + SECRET_LIFETIME,
        wrong: 0,
      },
    });
    return secret;
  }

  peer(): { pin: string; node: Id } | null {
    return this.store.read().peer;
  }

  isPeer(pin: string): boolean {
    const peer = this.peer();
    return peer !== null && samePin(peer.pin, pin);
  }

  /** `pin` is the checked key of the connection, never something the request says. */
  enroll(pin: string, request: EnrollRequest): EnrollResponse {
    const { secret, peer } = this.store.read();
    const answer = { node: this.node, protocol: PROTOCOL };
    if (peer) {
      // The secret has done its work. It only lets the same Home repeat its call until `hello`.
      if (!samePin(peer.pin, pin) || !secret) throw new LinkError('paired');
      if (!samePin(secret.hash, hashSecret(request.secret))) {
        throw new LinkError('bad_secret');
      }
      if (peer.node !== request.node) throw new LinkError('paired');
      requireProtocol(request.protocols);
      return answer;
    }
    if (
      !secret || this.now() >= secret.expires || secret.wrong >= MAX_WRONG_TRIES
    ) throw new LinkError('bad_secret');
    if (!samePin(secret.hash, hashSecret(request.secret))) {
      this.store.write({
        peer,
        secret: { ...secret, wrong: secret.wrong + 1 },
      });
      throw new LinkError('bad_secret');
    }
    requireProtocol(request.protocols);
    this.store.write({ secret, peer: { pin, node: request.node } });
    this.onPaired();
    return answer;
  }

  /** The first `hello` of the paired Home ends the use of the secret. */
  finish(): void {
    const { secret, peer } = this.store.read();
    if (peer && secret) this.store.write({ secret: null, peer });
  }

  unpair(): void {
    this.store.write({ secret: null, peer: null });
  }
}

export function requireProtocol(offered: number[]): void {
  if (!offered.includes(PROTOCOL)) throw new LinkError('version_unsupported');
}
