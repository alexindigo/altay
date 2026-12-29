// Whether an address leads to this Home itself. The addresses of the machine do not say it: in a container Home does not
// know the one that others use. So Home asks there, with a word that nobody else has, and looks whether that arrives.
import { get } from 'node:http';
import type { LookupFunction } from 'node:net';
import type { PublicHandler } from '#altay/net/public-server.ts';
import { HEALTH } from './health.ts';

/** The answer does not count, so a server that is not there costs no more than this. */
const WAIT_MS = 3_000;
const WORD = 'from';

export class Itself {
  /** Where Home listens for plain HTTP. */
  port: number | null = null;
  readonly #lookup?: LookupFunction;
  /** Words that are on their way, and whether they have arrived. */
  readonly #words = new Map<string, boolean>();

  constructor(lookup?: LookupFunction) {
    this.#lookup = lookup;
  }

  /** What arrives at Home goes through here. */
  watching(handler: PublicHandler): PublicHandler {
    return (request, info) => {
      const word = new URL(request.url).searchParams.get(WORD);
      if (word !== null && this.#words.has(word)) this.#words.set(word, true);
      return handler(request, info);
    };
  }

  async isAt(address: string): Promise<boolean> {
    if (this.port === null) return false;
    const word = crypto.randomUUID();
    this.#words.set(word, false);
    try {
      await this.#send(address, this.port, `${HEALTH}?${WORD}=${word}`);
      return this.#words.get(word)!;
    } finally {
      this.#words.delete(word);
    }
  }

  /** Until there is an answer, or none. */
  #send(host: string, port: number, path: string): Promise<void> {
    return new Promise((resolve) => {
      const lookup = this.#lookup;
      const request = get({
        host,
        port,
        path,
        agent: false,
        ...(lookup ? { lookup } : {}),
      }, () => request.destroy());
      const timer = setTimeout(() => request.destroy(), WAIT_MS);
      request.on('error', () => {});
      request.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
