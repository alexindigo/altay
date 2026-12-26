// Which version of an item each device last had with its content. After a MOVE, iOS asks only for the new ETag
// and then writes its own old copy with it, which would undo a change that it never read. See amendments 12, 19,
// 21 and 22 of the Home-Facade API.
//
// In memory only. What is not known here, such as a version from before the start or from the other node, is
// accepted, and the version that it replaces stays in the history.
import { createHash } from 'node:crypto';

export type Place = { path: string; name: string };

type Known = {
  device: string;
  /** The path of the collection, as a digest. */
  collection: string;
  /** Of the version that the device read or wrote. `null` if it is only known that it read another one. */
  version: string | null;
  /** It moved a newer one that it has not read. */
  isStale: boolean;
};

/** Who wrote a version here since the start. */
type Written = { device: string; version: string };

/** For a family with ten devices and five thousand items. About 25 MB with who wrote them. */
export const MAX_KNOWN = 50_000;

export class ReadVersions {
  /** By device and place. The one that was not used for the longest time comes first. */
  readonly #known = new Map<string, Known>();
  /** By place, in the same order. All devices that have a collection see it at the same path. */
  readonly #written = new Map<string, Written>();
  /** Something about them was dropped. That nothing is known then no longer shows that they read nothing. */
  readonly #incomplete = new Set<string>();

  constructor(private readonly limit: number = MAX_KNOWN) {}

  /** The device now has the content of this version. */
  note(device: string, place: Place, etag: string): void {
    this.#know(device, place, { version: digest(etag), isStale: false });
  }

  /** The device made this version. */
  wrote(device: string, place: Place, etag: string): void {
    this.note(device, place, etag);
    this.#write(place, { device, version: digest(etag) });
  }

  /** `shown` was moved, and is called `etag` at the new place. */
  moved(
    device: string,
    from: Place,
    to: Place,
    shown: string,
    etag: string | null,
  ): void {
    const known = this.#known.get(keyOf(from, device));
    const writer = this.#writerOf(from, shown);
    this.#known.delete(keyOf(from, device));
    this.#known.delete(keyOf(to, device));
    this.#written.delete(keyOf(from));
    this.#written.delete(keyOf(to));
    if (writer !== null && etag !== null) {
      this.#write(to, { device: writer, version: digest(etag) });
    }
    if (known === undefined) {
      if (this.#cannotHaveRead(device, writer)) {
        this.#know(device, to, { version: null, isStale: true });
      }
    } else if (known.version !== digest(shown)) {
      this.#know(device, to, { version: known.version, isStale: true });
    } else if (etag !== null) this.note(device, to, etag);
  }

  /** Whether the next write there would undo something. True once: the device may insist. */
  refuses(device: string, place: Place): boolean {
    const known = this.#known.get(keyOf(place, device));
    if (!known?.isStale) return false;
    known.isStale = false;
    return true;
  }

  /** The device was somewhere else, and may have read newer versions of what is in this collection there. */
  forget(device: string, path: string): void {
    const collection = digest(path);
    for (const [key, known] of this.#known) {
      if (known.device === device && known.collection === collection) {
        this.#known.delete(key);
      }
    }
  }

  #writerOf(place: Place, etag: string): string | null {
    const written = this.#written.get(keyOf(place));
    return written?.version === digest(etag) ? written.device : null;
  }

  /** For a version of which it is not known that the device read it. */
  #cannotHaveRead(device: string, writer: string | null): boolean {
    return writer !== null && writer !== device &&
      !this.#incomplete.has(device);
  }

  #know(
    device: string,
    place: Place,
    known: Pick<Known, 'version' | 'isStale'>,
  ): void {
    const dropped = putLast(
      this.#known,
      keyOf(place, device),
      { ...known, device, collection: digest(place.path) },
      this.limit,
    );
    if (dropped !== null) this.#incomplete.add(dropped.device);
  }

  #write(place: Place, written: Written): void {
    putLast(this.#written, keyOf(place), written, this.limit);
  }
}

/** Returns what had to go to make room. */
function putLast<T>(
  map: Map<string, T>,
  key: string,
  value: T,
  limit: number,
): T | null {
  map.delete(key);
  map.set(key, value);
  if (map.size <= limit) return null;
  const [[oldest, dropped]] = map;
  map.delete(oldest);
  return dropped;
}

function keyOf({ path, name }: Place, device: string | null = null): string {
  return digest(JSON.stringify([device, path, name]));
}

/** Names and ETags can be long, so that only this has a fixed size. */
function digest(text: string): string {
  return createHash('sha256').update(text).digest('base64url').slice(0, 22);
}
