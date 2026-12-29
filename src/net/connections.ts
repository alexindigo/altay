// Who holds how many connections. Used by both servers.
import { isIPv4 } from 'node:net';

/**
 * What counts as one address: an IPv4 address, or the first half of an IPv6 address, because a home or
 * a rented server gets that many IPv6 addresses at once. `length`: in blocks of 16 bits.
 */
export function addressGroup(address: string | undefined, length = 4): string {
  const text = (address ?? '').split('%')[0].toLowerCase();
  const mapped = text.replace(/^::ffff:/, '');
  if (isIPv4(mapped)) return mapped;
  const [front, back] = text.split('::');
  const parts = front ? front.split(':') : [];
  if (back !== undefined) {
    const rest = back ? back.split(':').length : 0;
    while (parts.length + rest < 8) parts.push('0');
    if (back) parts.push(...back.split(':'));
  }
  return parts.slice(0, length).map((part) => part.replace(/^0+(?=.)/, ''))
    .join(':');
}

/** Counts connections by address. The key of a connection can be anything that names it. */
export class Connections<Key> {
  /** The oldest first. */
  readonly #groups = new Map<Key, string>();
  readonly #counts = new Map<string, number>();

  get size(): number {
    return this.#groups.size;
  }

  count(address: string | undefined): number {
    return this.#counts.get(addressGroup(address)) ?? 0;
  }

  enter(key: Key, address: string | undefined): void {
    this.leave(key);
    const group = addressGroup(address);
    this.#groups.set(key, group);
    this.#counts.set(group, (this.#counts.get(group) ?? 0) + 1);
  }

  leave(key: Key): void {
    const group = this.#groups.get(key);
    if (group === undefined) return;
    this.#groups.delete(key);
    const count = this.#counts.get(group)! - 1;
    if (count) this.#counts.set(group, count);
    else this.#counts.delete(group);
  }

  /** The oldest of an address that has more than `perAddress`, or of all if there are more than `total`. */
  excess(
    address: string | undefined,
    limits: { perAddress: number; total: number },
  ): Key | undefined {
    const group = addressGroup(address);
    const crowded = this.count(address) > limits.perAddress;
    if (!crowded && this.size <= limits.total) return undefined;
    for (const [key, one] of this.#groups) {
      if (!crowded || one === group) return key;
    }
  }
}
