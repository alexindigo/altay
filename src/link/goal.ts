// What one visit has to do: everything that was there when it began, in both directions. Apps can save faster than a
// slow line carries it, so without such an end a visit would go on for as long as they do.
import type { Cut } from '#altay/contract/ids.ts';
import type { LogPage } from '#altay/contract/revision.ts';
import { seqOf } from '#altay/store/link/cuts.ts';

export class Goal {
  /** The end of Home's log at the beginning of the visit. */
  readonly #ours: number;
  /** The end of the Facade's log in its first answer. */
  #theirs: number | null = null;
  #hasTaken = false;
  #hasSent = false;

  constructor(head: Cut) {
    this.#ours = seqOf(head);
  }

  /** The Facade has given this page. Asking after a position confirms it, and only then that part is done. */
  noteTaken(after: Cut, { entries, head }: Pick<LogPage, 'entries' | 'head'>) {
    this.#theirs ??= seqOf(head);
    if (entries.length === 0 || seqOf(after) >= this.#theirs) {
      this.#hasTaken = true;
    }
  }

  /** The Facade has this log up to here. */
  noteSent(processed: Cut) {
    if (seqOf(processed) >= this.#ours) this.#hasSent = true;
  }

  get hasSent(): boolean {
    return this.#hasSent;
  }

  get isReached(): boolean {
    return this.#hasTaken && this.#hasSent;
  }
}
