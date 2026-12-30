// What is known about an address from its passwords. It decides who waits longer, and never who gets in.
import { addressGroup } from '#altay/net/connections.ts';

/** Each wrong password of an address puts it back by so many turns. */
export const TURNS_PER_WRONG = 64;
export const MAX_WRONG = 8;
const MAX_KNOWN = 10_000;

/** 48 bits of an IPv6 address: anybody can get so many networks of 64 bits for nothing. */
const groupOf = (address: string) => addressGroup(address, 3);

export class Standing {
  readonly #most: number;
  /** Wrong passwords since the last right one, by group. 0: the last one was right. The longest unused is first. */
  readonly #wrong = new Map<string, number>();

  constructor(most: number = MAX_KNOWN) {
    this.#most = most;
  }

  /** The same wrong password again does not count, so the caller must not tell of it. */
  note(address: string | null, isRight: boolean): void {
    if (address === null) return;
    const group = groupOf(address);
    const wrong = isRight ? 0 : (this.#wrong.get(group) ?? 0) + 1;
    this.#wrong.delete(group);
    this.#wrong.set(group, Math.min(wrong, MAX_WRONG));
    if (this.#wrong.size > this.#most) {
      this.#wrong.delete(this.#wrong.keys().next().value!);
    }
  }

  /** In turns. `null` is Home's own work for the admin, which goes first, like whoever had a right password. */
  delay(address: string | null): number {
    if (address === null) return -Infinity;
    const wrong = this.#wrong.get(groupOf(address));
    if (wrong === undefined) return 0;
    return wrong === 0 ? -Infinity : wrong * TURNS_PER_WRONG;
  }
}
