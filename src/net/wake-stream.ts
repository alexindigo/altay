// The Facade's end of the wake signal: one quiet stream that Home opens, as server-sent events. It only says that Home
// should come, and never what is new. See the Home-Facade API, amendment 35.
import type { IncomingMessage, ServerResponse } from 'node:http';

/** Below the prefix of the link. Not a call: it has no session, no input and no end. */
export const WAKE_PATH = 'wake';

const COME = 'data: come\n\n';
/** A comment, which means nothing. */
const SIGN = ':\n\n';

export type WakeTimes = {
  /** How often the Facade sends a sign of life. Home answers each one at once. */
  signMs: number;
  /** Without anything from the other side for so long, the line is dead. */
  silentMs: number;
};

export const WAKE_TIMES: WakeTimes = { signMs: 30_000, silentMs: 75_000 };

/** Whoever has something for Home calls `ring`. Returns how to stop that. */
export type Listen = (ring: () => void) => () => void;

export class WakeStream {
  readonly #listen: Listen;
  readonly #times: WakeTimes;
  /** Of the present one. */
  #end: (() => void) | null = null;

  constructor(listen: Listen, times = WAKE_TIMES) {
    this.#listen = listen;
    this.#times = times;
  }

  /** Takes the place of the stream before. Resolves when it is over. `isHome`: is it still the paired one? */
  open(
    request: IncomingMessage,
    response: ServerResponse,
    isHome: () => boolean,
  ): Promise<void> {
    this.end();
    const { signMs, silentMs } = this.#times;
    return new Promise((resolve) => {
      const end = () => {
        if (this.#end === end) this.#end = null;
        clearInterval(signs);
        clearTimeout(silence);
        stop();
        request.destroy();
        response.destroy();
        resolve();
      };
      const say = (text: string) => {
        if (isHome()) response.write(text);
        else end();
      };
      const signs = setInterval(() => say(SIGN), signMs);
      let silence = setTimeout(end, silentMs);
      let stop = () => {};
      this.#end = end;
      request.on('data', () => {
        clearTimeout(silence);
        silence = setTimeout(end, silentMs);
      });
      for (const event of ['end', 'close', 'error']) request.on(event, end);
      for (const event of ['close', 'error']) response.on(event, end);
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
      });
      response.write(SIGN);
      stop = this.#listen(() => say(COME));
    });
  }

  end(): void {
    this.#end?.();
  }
}

/** Finds the signals in what comes from the Facade, wherever it was cut on its way. */
export class WakeReader {
  #rest = '';

  /** Is there one? Any other line is a sign of life. */
  read(text: string): boolean {
    const lines = (this.#rest + text).split('\n');
    // No line that means something is longer.
    this.#rest = lines.pop()!.slice(0, 100);
    return lines.some((line) => line.startsWith('data:'));
  }
}
