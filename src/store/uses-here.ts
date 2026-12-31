// When each device was last used at the Facade. Home does not hear of it otherwise, so it gets this with each visit. It is
// only in memory: a Facade writes nothing down about who comes and when, and after a restart it begins again without
// anything. See the Home-Facade API, amendment 37.
import type { Id } from '#altay/contract/ids.ts';
import { type DeviceUse, MAX_USES } from '#altay/net/link-calls.ts';
import { USE_STEP_MS } from './last-use.ts';

export type NewUses = {
  uses: DeviceUse[];
  /** The number of the last one of them. Whoever has them asks for those after it. */
  through: number;
};

export class UsesHere {
  /** The one that was noted last comes last. */
  readonly #uses = new Map<Id, { time: number; number: number }>();
  /** Of the last note. */
  #last = 0;
  #onFirst = () => {};

  /** Told when a device is used for the first time since this node has started. */
  onFirst(listener: (() => void) | null): void {
    this.#onFirst = listener ?? (() => {});
  }

  /** The time is to the minute, and nothing else is kept. */
  note(device: Id, now: number): void {
    const time = now - now % USE_STEP_MS;
    const before = this.#uses.get(device);
    if (before?.time === time) return;
    this.#uses.delete(device);
    this.#uses.set(device, { time, number: ++this.#last });
    if (before === undefined) this.#onFirst();
  }

  /** What came after this number, the oldest first. What is too much for one answer comes with the next one. */
  since(number: number): NewUses {
    const uses: DeviceUse[] = [];
    let through = number;
    for (const [device, one] of this.#uses) {
      if (one.number <= number) continue;
      if (uses.length === MAX_USES) break;
      uses.push({ device, time: one.time });
      through = one.number;
    }
    return { uses, through };
  }
}
