// The marks that a node has cleaned up. See the Home-Facade API, amendment 36.
import type { Mark } from '#altay/contract/ids.ts';

/** About 10 MiB of memory. A thousand versions can name so many. */
const MOST = 100_000;

/**
 * What the versions named that this node has removed since its run began. The peer can still have them, and a new version
 * at such a position would be hidden there. Only in memory: nobody can have named a run before it began. A forged version
 * can name what it likes, so there is a limit. Beyond it only a new run helps, and `isFull` asks for one.
 */
export class CleanedNames {
  readonly #marks = new Set<Mark>();
  readonly #most: number;
  #isFull = false;

  constructor(most = MOST) {
    this.#most = most;
  }

  get isFull(): boolean {
    return this.#isFull;
  }

  has(mark: Mark): boolean {
    return this.#marks.has(mark);
  }

  /** More than needed does no harm, for example when the transaction fails. */
  add(marks: Iterable<Mark>): void {
    for (const mark of marks) {
      if (this.#isFull) return;
      this.#marks.add(mark);
      if (this.#marks.size <= this.#most) continue;
      this.#marks.clear();
      this.#isFull = true;
    }
  }

  /** A new run has begun. */
  forget(): void {
    this.#marks.clear();
    this.#isFull = false;
  }
}
