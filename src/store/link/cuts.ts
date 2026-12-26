// Positions as the two nodes compare them. See the Home-Facade API, sections 3 and 8.4. Pure functions.
import type { Cut, Run } from '#altay/contract/ids.ts';
import type { State } from '#altay/contract/revision.ts';
import { parsePosition } from '#altay/crypto/ids.ts';

/** `seq` grows across runs. Nothing yet is 0. */
export function seqOf(cut: Cut): number {
  if (cut === null) return 0;
  const at = parsePosition(cut);
  if (at === null) throw new TypeError('not a position');
  return at.seq;
}

export function runsContain(runs: readonly Run[], cut: Cut): boolean {
  if (cut === null) return true;
  const at = parsePosition(cut);
  return at !== null &&
    runs.some(({ run, first, last }) =>
      run === at.run && first <= at.seq && at.seq <= last
    );
}

type Side = Pick<State, 'runs' | 'processed' | 'confirmed'>;

/** Was the node with the state `mine` rolled back, judged by its peer's state? Cases 2 and 3 of 8.4. */
export function rolledBack(mine: Side, theirs: Side): boolean {
  return !runsContain(mine.runs, theirs.processed) ||
    seqOf(mine.processed) < seqOf(theirs.confirmed);
}

/** For each run, the last position that counts as processed when `cut` does. */
export function processedUpTo(cut: Cut, runs: readonly Run[]): Cut[] {
  if (cut === null) return [];
  const seq = seqOf(cut);
  return [
    cut,
    ...runs.filter(({ first }) => first <= seq)
      .map(({ run, last }) => `${run}.${Math.min(last, seq)}`),
  ];
}
