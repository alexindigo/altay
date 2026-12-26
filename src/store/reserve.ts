// Space kept free for deletions. See the Home-Facade API, amendment 3: a full disk must not stop them,
// because some apps forget a deletion whatever the answer is.

export const RESERVE_BYTES = 16 * 1024 * 1024;
const STEP = 1024 * 1024;
/** What has to be free beside the reserve before there is room again: enough for the largest item. */
export const ROOM_BYTES = 8 * 1024 * 1024;

export interface Reserve {
  /** True when the whole reserve is there. Takes the space back if some was given up. */
  refill(): boolean;
  /** Gives some space back to the disk. False when nothing is left. */
  release(): boolean;
  /** True when the whole reserve is there, and beside it room for ordinary writes. Asks the disk. */
  hasRoom(): boolean;
}

/** For a store without a reserve. */
export const NO_RESERVE: Reserve = {
  refill: () => true,
  release: () => false,
  hasRoom: () => true,
};

/** A file that does nothing but take up space. */
export class ReserveFile implements Reserve {
  readonly #path: string;
  readonly #bytes: number;
  #size: number;

  constructor(path: string, bytes: number = RESERVE_BYTES) {
    this.#path = path;
    this.#bytes = bytes;
    this.#size = sizeOf(path);
  }

  refill(): boolean {
    // The process may have ended while it asked for room.
    if (this.#size > this.#bytes) this.#shrinkTo(this.#bytes);
    return this.#growTo(this.#bytes);
  }

  hasRoom(): boolean {
    if (!this.refill()) return false;
    const hasRoom = this.#growTo(this.#bytes + ROOM_BYTES);
    this.#shrinkTo(this.#bytes);
    return hasRoom;
  }

  release(): boolean {
    if (this.#size === 0) return false;
    this.#shrinkTo(Math.max(0, this.#size - STEP));
    return true;
  }

  #shrinkTo(size: number): void {
    Deno.truncateSync(this.#path, size);
    this.#size = size;
  }

  #growTo(size: number): boolean {
    if (this.#size >= size) return true;
    try {
      const file = Deno.openSync(this.#path, {
        append: true,
        create: true,
        mode: 0o600,
      });
      try {
        while (this.#size < size) {
          const block = randomBlock(Math.min(STEP, size - this.#size));
          this.#size += file.writeSync(block);
        }
        file.syncSync();
      } finally {
        file.close();
      }
      return true;
    } catch {
      // The disk is full. What was written stays reserved.
      this.#size = sizeOf(this.#path);
      return false;
    }
  }
}

/** Random, so that a file system that compresses cannot save the space. */
function randomBlock(length: number): Uint8Array<ArrayBuffer> {
  const block = new Uint8Array(length);
  for (let at = 0; at < length; at += 65536) {
    crypto.getRandomValues(block.subarray(at, at + 65536));
  }
  return block;
}

function sizeOf(path: string): number {
  try {
    return Deno.statSync(path).size;
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return 0;
    throw error;
  }
}
