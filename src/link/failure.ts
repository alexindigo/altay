// What Home does after a failure. See the table in section 8.4 of the Home-Facade API.
import type { Id } from '#altay/contract/ids.ts';
import type { CallName } from '#altay/net/link-calls.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import { UnexpectedRollback } from '#altay/store/link/exchange.ts';
import { FalsePositionError } from '#altay/store/link/link-store.ts';
import { StorageFullError } from '#altay/store/store.ts';

export type LinkProblem =
  /** The Facade has no space. Tried again every minute. */
  | 'facade-full'
  /** Home has no space. Tried again every minute. */
  | 'home-full'
  /** One of the two programs has to be updated. */
  | 'version'
  /** The Facade does not accept this Home any more: pair again. */
  | 'refused'
  /** Home knows only the public name, which leads to itself. The admin has to say where the Facade is (amendment 31). */
  | 'no-address'
  /** Another server answers at the address. Tried again, because a name can lead to the right one later. */
  | 'wrong-server'
  /** Something that makes no sense, on either side. */
  | 'failed'
  /** The Facade has collections that Home cannot open. The admin has to agree to lose them (10.1). */
  | 'unrecoverable'
  /**
   * The Facade says that Home removed devices, collections or conflicts that Home never removed (7.5, amendment 25), and
   * the link goes on without them. Or it has something at a position that only Home can give: nothing of that page is
   * applied, and Home tries again. Somebody else may control the Facade.
   */
  | 'false-marks'
  /**
   * The Facade says that Home was rolled back, and nobody at Home knows of a restore (amendment 25). Nothing was applied.
   * Tried again until the Facade says something else or the admin says that it is true.
   */
  | 'unexpected-rollback';

/** Why the link is down, for the log. */
export type Cause = {
  /** The call that failed, or the way to the Facade before the first one. `null` when something else did. */
  call: CallName | 'connect' | null;
  /** Milliseconds from its beginning to its end. */
  waited: number;
  /** Fixed words, never content or names. */
  end: string;
};

/** Home cannot open them, and must not lose them without asking (10.1). */
export class Unrecoverable extends Error {
  override name = 'Unrecoverable';
  constructor(readonly collections: Id[]) {
    super('Home cannot open some of the calendars or address books');
  }
}

/** How a session ended, in words. */
export function endOf(error: unknown): string {
  if (
    error instanceof LinkError || error instanceof LinkFailure ||
    error instanceof StartAgain || error instanceof Unrecoverable
  ) return error.message;
  if (error instanceof StorageFullError) return 'no space left at Home';
  if (error instanceof UnexpectedRollback) {
    return 'the Facade says that Home was rolled back';
  }
  if (error instanceof FalsePositionError) {
    return 'the Facade has something that only Home can give';
  }
  return 'something failed at Home itself';
}

export type Reaction = {
  problem: LinkProblem | null;
  /** Milliseconds until the next visit. `null`: not before the admin acts. */
  pause: number | null;
};

const MINUTE = 60_000;
export const FIRST_PAUSE_MS = 5000;
const PAUSES = [FIRST_PAUSE_MS, 15_000, MINUTE];

/** `failures`: since the last good visit. After the first ones Home comes as often as when all is well. */
export function pauseAfter(failures: number): number {
  return PAUSES[failures - 1] ?? 5 * MINUTE;
}

/** The session must begin again at `hello`, and nothing is wrong. */
export class StartAgain extends Error {
  override name = 'StartAgain';
  constructor() {
    super('both have to begin again');
  }
}

/** `failures` counts this one. */
export function reactTo(error: unknown, failures: number): Reaction {
  const again = (problem: LinkProblem | null) => ({
    problem,
    pause: pauseAfter(failures),
  });
  const stop = (problem: LinkProblem) => ({ problem, pause: null });
  if (error instanceof StorageFullError) {
    return { problem: 'home-full', pause: MINUTE };
  }
  if (error instanceof LinkError) {
    switch (error.code) {
      case 'unauthorized':
        return stop('refused');
      case 'version_unsupported':
        return stop('version');
      case 'bad_request':
        return stop('failed');
      case 'storage_full':
        return { problem: 'facade-full', pause: MINUTE };
      case 'hello_needed':
      case 'full_needed':
        return again(null);
      default:
        return again('failed');
    }
  }
  if (error instanceof LinkFailure) {
    switch (error.reason) {
      case 'no_address':
        return stop('no-address');
      case 'wrong_peer':
        return again('wrong-server');
      case 'unreachable':
        return again(null);
      default:
        return again('failed');
    }
  }
  if (error instanceof StartAgain) return again(null);
  if (error instanceof UnexpectedRollback) return again('unexpected-rollback');
  if (error instanceof FalsePositionError) return again('false-marks');
  return again('failed');
}

/** Nothing is wrong, but the visit has to go on at `hello`. Once in each visit: a second time counts as a failure. */
export function beginsAgain(error: unknown): boolean {
  return error instanceof StartAgain || error instanceof LinkError &&
      (error.code === 'hello_needed' || error.code === 'full_needed');
}

/** Nobody has answered, or the connection broke. */
export function isUnreached(error: unknown): boolean {
  return error instanceof LinkFailure && error.reason === 'unreachable';
}
