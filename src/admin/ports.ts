// What the pages need from the public server and from the link. The program connects it to `src/net/` and `src/link/`.
import type { Id } from '#altay/contract/ids.ts';
import type { Access } from '#altay/contract/revision.ts';
import type { PairingCode } from '#altay/net/pairing-code.ts';
import type { Database } from '#altay/store/database.ts';
import type { LinkChange } from './link-minutes.ts';
import type { Certificate, Link } from './types.ts';

/** `changes`: when the link came up or went down, the oldest first, at least for the last 30 minutes. */
export type LinkStatus =
  & Omit<Extract<Link, { minutes: unknown }>, 'minutes'>
  & { changes: readonly LinkChange[] };

export interface PublicServer {
  /** `null` without a public server. */
  link(): LinkStatus | null;
  /** The one that apps get at home. */
  certificate(): Certificate;
  /**
   * `address`: what the admin typed. Throws an `AddressRefused`, or the `LinkError` or `LinkFailure` of `enroll`. Home is
   * unchanged then.
   */
  pair(code: PairingCode, address: string): Promise<void>;
  /** The same public server is somewhere else now. Throws an `AddressRefused`. `false` when none is paired. */
  changeAddress(address: string): Promise<boolean>;
  /** Home checks in now. Returns when it has been there or could not get there. `false` when none is paired. */
  checkNow(): Promise<boolean>;
  /** Also works when the server does not answer. `isExposed`: replaces everything secret that it had. */
  unpair(isExposed: boolean): Promise<void>;
}

/** What the full exchange after a restore has found (Home-Facade API, 10.1). */
export type Found = {
  /** Still going on. Always `false` without a public server. */
  waiting: boolean;
  /** Collections whose roots nobody has. The exchange stands still until the admin agrees to lose them. */
  unrecoverable: Id[];
  /** The Facade says that Home was rolled back, and Home knows of no restore: is it true (amendment 25)? */
  asked: boolean;
  /** Devices that only the Facade knew, and that were removed. */
  lostDevices: number;
  differences: {
    device: Id;
    collection: Id;
    home: Access | null;
    facade: Access | null;
  }[];
};

export interface Exchange {
  found(db: Database): Found;
  /**
   * The exchange goes on without them. What can be opened by now must not be lost: that can only be checked inside
   * the write that removes them.
   */
  acceptLoss(collections: Id[]): Promise<void>;
  /** The link tries again now: the admin has decided something. */
  retry(): void;
  /** Part of a transaction. The admin has seen everything. */
  forget(db: Database): void;
}
