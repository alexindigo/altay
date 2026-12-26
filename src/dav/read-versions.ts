// Which version of an item each device last had with its content. After a MOVE, iOS asks only for the new ETag
// and then writes its own old copy with it, which would undo a change that it never read. See amendment 12 of the
// Home-Facade API.
//
// In memory only, and forgetting is always right: a write is then accepted, and the version that it replaces stays
// in the history.
import { createHash } from 'node:crypto';

export type Place = { path: string; name: string };

type Known = {
  /** Of the version that the device read or wrote. */
  version: string;
  /** It moved a newer one that it has not read. */
  isStale: boolean;
};

/** For a family with ten devices and five thousand items. About 10 MB. */
export const MAX_KNOWN = 50_000;

export class ReadVersions {
  /** The one that was not used for the longest time comes first. */
  readonly #known = new Map<string, Known>();
  /** What a device knew before it was forgotten has an older number in its key. */
  readonly #ages = new Map<string, number>();

  constructor(private readonly limit: number = MAX_KNOWN) {}

  /** The device now has the content of this version. */
  note(device: string, place: Place, etag: string): void {
    this.#set(this.#key(device, place), {
      version: digest(etag),
      isStale: false,
    });
  }

  /** `shown` was moved, and is called `etag` at the new place. */
  moved(
    device: string,
    from: Place,
    to: Place,
    shown: string,
    etag: string | null,
  ): void {
    const old = this.#key(device, from);
    const known = this.#known.get(old);
    this.#known.delete(old);
    const goal = this.#key(device, to);
    this.#known.delete(goal);
    if (known === undefined) return;
    if (known.version !== digest(shown)) {
      this.#set(goal, { version: known.version, isStale: true });
    } else if (etag !== null) this.note(device, to, etag);
  }

  /** Whether the next write there would undo something. True once: the device may insist. */
  refuses(device: string, place: Place): boolean {
    const known = this.#known.get(this.#key(device, place));
    if (!known?.isStale) return false;
    known.isStale = false;
    return true;
  }

  /** The device was somewhere else, and may have read newer versions there. */
  forget(device: string): void {
    this.#ages.set(device, (this.#ages.get(device) ?? 0) + 1);
  }

  #set(key: string, known: Known): void {
    this.#known.delete(key);
    this.#known.set(key, known);
    if (this.#known.size <= this.limit) return;
    const [oldest] = this.#known.keys();
    this.#known.delete(oldest);
  }

  #key(device: string, { path, name }: Place): string {
    const age = this.#ages.get(device) ?? 0;
    return digest(JSON.stringify([device, age, path, name]));
  }
}

/** Names and ETags can be long, so that only this has a fixed size. */
function digest(text: string): string {
  return createHash('sha256').update(text).digest('base64url').slice(0, 22);
}
