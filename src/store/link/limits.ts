// How much fits into one page. See the Home-Facade API, section 8.1.
import { MAX_PAGE_BYTES } from '#altay/net/link-calls.ts';

export type PageLimits = {
  bytes: number;
  /** Log entries or revisions. */
  items: number;
};

export const PAGE_LIMITS: PageLimits = { bytes: MAX_PAGE_BYTES, items: 5000 };

/** For the names and brackets around the lists of a page. */
const FRAME = 1024;

/** The space left in one page. The first thing always fits, so that every page brings the exchange on. */
export class Budget {
  #bytes = FRAME;
  #items = 0;
  #empty = true;

  constructor(private readonly limits: PageLimits) {}

  /** Takes the space, if there is enough. `items` is 0 for what only counts by its size. */
  take(value: unknown, items = 1): boolean {
    const bytes = this.#bytes + JSON.stringify(value).length + 1;
    const total = this.#items + items;
    if (
      !this.#empty && (bytes > this.limits.bytes || total > this.limits.items)
    ) return false;
    this.#bytes = bytes;
    this.#items = total;
    this.#empty = false;
    return true;
  }
}
