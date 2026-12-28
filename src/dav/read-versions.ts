// Which version of an item each device last had with its content. After a MOVE, iOS asks only for the new ETag
// and then writes its own old copy with it, which would undo a change that it never read. See amendments 12, 19,
// 21 and 22 of the Home-Facade API.
//
// In memory only. What is not known here, such as a version from before the start or from the other node, is
// accepted, and the version that it replaces stays in the history.
//
// KDE does the opposite: it goes on with the ETag from before its own move, and drops the edit when that is refused.
// So this also remembers what a device has moved. See amendment 29.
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

/** What a device moved after it had read it, or perhaps had. */
type Moved = {
  /** At the new place. */
  etag: string;
  /** Its ETags from before, as digests, the latest one last. */
  before: string[];
};

/** Who wrote a version here since the start. */
type Written = { device: string; version: string };

/** For a family with ten devices and five thousand items. About 25 MB with who wrote them. */
export const MAX_KNOWN = 50_000;

/** Moves are rare, and only matter until the next refresh of the app. */
export const MAX_MOVED = 5_000;

/** Of one item that a device moves again and again before it refreshes. */
const MAX_BEFORE = 10;

export class ReadVersions {
  /** By device and place. The one that was not used for the longest time comes first. */
  readonly #known = new Map<string, Known>();
  /** By place, in the same order. All devices that have a collection see it at the same path. */
  readonly #written = new Map<string, Written>();
  /** By device and new place, in the same order. */
  readonly #moved = new Map<string, Moved>();
  /** Something about them was dropped. That nothing is known then no longer shows that they read nothing. */
  readonly #incomplete = new Set<string>();

  constructor(
    private readonly limit: number = MAX_KNOWN,
    private readonly movedLimit: number = MAX_MOVED,
  ) {}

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
    const earlier = this.#moved.get(keyOf(from, device));
    this.#known.delete(keyOf(from, device));
    this.#known.delete(keyOf(to, device));
    this.#moved.delete(keyOf(from, device));
    this.#moved.delete(keyOf(to, device));
    this.#written.delete(keyOf(from));
    this.#written.delete(keyOf(to));
    if (writer !== null && etag !== null) {
      this.#write(to, { device: writer, version: digest(etag) });
    }
    const isUnread = known === undefined
      ? this.#cannotHaveRead(device, writer)
      : known.version !== digest(shown);
    if (isUnread) {
      const version = known?.version ?? null;
      this.#know(device, to, { version, isStale: true });
    } else if (etag !== null) {
      if (known !== undefined) this.note(device, to, etag);
      const before = earlier?.etag === shown ? earlier.before : [];
      putLast(this.#moved, keyOf(to, device), {
        etag,
        before: [...before, digest(shown)].slice(-MAX_BEFORE),
      }, this.movedLimit);
    }
  }

  /**
   * The ETags that a device names in a condition. One from before its own move is replaced by the one that the item got
   * with the move. The store then refuses it like any other, if somebody has changed the item since.
   */
  sinceMove(device: string, place: Place, etags: string[]): string[] {
    const moved = this.#moved.get(keyOf(place, device));
    if (moved === undefined) return etags;
    return etags.map((etag) =>
      moved.before.includes(digest(etag)) ? moved.etag : etag
    );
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
