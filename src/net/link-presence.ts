// Whether Home is there, as the Facade sees it. Home opens every connection, and while the link is up it always has a
// call open or begins the next one at once.
import type { LinkHandlers } from './link-server.ts';

/** Home can be busy with a large page between two calls, and rests for up to a minute after a failure. */
const QUIET_MS = 90_000;

export type PresenceChange =
  /** `away`: milliseconds since the last call before. `null` for the first one. */
  | { isUp: true; away: number | null }
  /** `silent`: milliseconds since the last call. `hellos`: how often Home said only `hello` since then. */
  | { isUp: false; silent: number; hellos: number };

export class LinkPresence {
  readonly #onChange: (change: PresenceChange) => void;
  readonly #quietMs: number;
  readonly #now: () => number;
  /** When the last call ended. */
  #lastEnd: number | null = null;
  #hellos = 0;
  #isUp = false;
  #isClosed = false;
  #open = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    onChange: (change: PresenceChange) => void,
    { quietMs = QUIET_MS, now = Date.now } = {},
  ) {
    this.#onChange = onChange;
    this.#quietMs = quietMs;
    this.#now = now;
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
    return {
      hello: (state, call) => {
        this.#hellos++;
        return hello(state, call);
      },
      ...Object.fromEntries(watched),
    } as LinkHandlers;
  }

  /** Nothing is told any more. */
  close(): void {
    this.#isClosed = true;
    clearTimeout(this.#timer);
  }

  #begin(): void {
    this.#open++;
    this.#hellos = 0;
    clearTimeout(this.#timer);
    const last = this.#lastEnd;
    this.#set({ isUp: true, away: last === null ? null : this.#now() - last });
  }

  #end(): void {
    if (--this.#open > 0 || this.#isClosed) return;
    const end = this.#lastEnd = this.#now();
    this.#timer = setTimeout(() => {
      const silent = this.#now() - end;
      this.#set({ isUp: false, silent, hellos: this.#hellos });
    }, this.#quietMs);
  }

  #set(change: PresenceChange): void {
    if (this.#isUp === change.isUp || this.#isClosed) return;
    this.#isUp = change.isUp;
    this.#onChange(change);
  }
}
