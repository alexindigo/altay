// Whether Home is there, as the Facade sees it. Home opens every connection, and while the link is up it always has a
// call open or begins the next one at once.
import type { LinkHandlers } from './link-server.ts';

/** Home can be busy with a large page between two calls, and rests for up to a minute after a failure. */
const QUIET_MS = 90_000;

export class LinkPresence {
  readonly #onChange: (isUp: boolean) => void;
  readonly #quietMs: number;
  #isUp = false;
  #isClosed = false;
  #open = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(onChange: (isUp: boolean) => void, quietMs = QUIET_MS) {
    this.#onChange = onChange;
    this.#quietMs = quietMs;
  }

  /** `hello` alone does not count: Home can still find that something is wrong, and says it again and again. */
  watch({ hello, ...others }: LinkHandlers): LinkHandlers {
    const watched = Object.entries(others).map(([name, handler]) => [
      name,
      async (...parts: unknown[]) => {
        this.#begin();
        try {
          return await (handler as (...parts: unknown[]) => unknown)(...parts);
        } finally {
          this.#end();
        }
      },
    ]);
    return { hello, ...Object.fromEntries(watched) } as LinkHandlers;
  }

  /** Nothing is told any more. */
  close(): void {
    this.#isClosed = true;
    clearTimeout(this.#timer);
  }

  #begin(): void {
    this.#open++;
    clearTimeout(this.#timer);
    this.#set(true);
  }

  #end(): void {
    if (--this.#open > 0 || this.#isClosed) return;
    this.#timer = setTimeout(() => this.#set(false), this.#quietMs);
  }

  #set(isUp: boolean): void {
    if (this.#isUp === isUp || this.#isClosed) return;
    this.#isUp = isUp;
    this.#onChange(isUp);
  }
}
