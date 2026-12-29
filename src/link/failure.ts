// What Home does after a failure. See the table in section 8.4 of the Home-Facade API.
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

export type Reaction = {
  problem: LinkProblem | null;
  /** Milliseconds until the next `hello`. `null`: not before the admin acts. */
  pause: number | null;
};

const MINUTE = 60_000;

/** Grows with the number of failures since the last success: 1, 2, 4 seconds and so on, at most a minute. */
export function pauseAfter(failures: number): number {
  return Math.min(MINUTE, 1000 * 2 ** Math.max(0, failures - 1));
}

/** The session must begin again at `hello`, and nothing is wrong. */
export class StartAgain extends Error {
  override name = 'StartAgain';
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
      case 'wrong_cut':
        return startAgain(failures);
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
  if (error instanceof StartAgain) return startAgain(failures);
  if (error instanceof UnexpectedRollback) return again('unexpected-rollback');
  if (error instanceof FalsePositionError) return again('false-marks');
  return again('failed');
}

/** At once, but not again and again. */
const startAgain = (failures: number): Reaction => ({
  problem: null,
  pause: failures <= 1 ? 0 : pauseAfter(failures - 1),
});
