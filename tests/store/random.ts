// Random numbers that can be repeated: a failing test names its seed.

export class Random {
  #state: number;
  constructor(seed: number) {
    this.#state = seed >>> 0;
  }

  /** From 0 up to, but without, `limit` (mulberry32). */
  below(limit: number): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor(((t ^ (t >>> 14)) >>> 0) / 4294967296 * limit);
  }

  chance(percent: number): boolean {
    return this.below(100) < percent;
  }

  pick<T>(list: readonly T[]): T {
    return list[this.below(list.length)];
  }

  shuffled<T>(list: readonly T[]): T[] {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.below(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
}

/** `Random` uses 32 bits. */
export const MAX_SEED = 0xffffffff;

/** The seed of one history. After the last seed comes 0, so each can be given again. */
export function seedAt(seed: number, index: number): number {
  return (seed + index) >>> 0;
}

/** A setting from the environment. Refuses what would silently test nothing, or the same again. */
export function wholeNumber(
  name: string,
  text: string | undefined,
  usual: number,
  least: number,
  most: number,
): number {
  if (text === undefined) return usual;
  const number = Number(text);
  if (
    !/^[0-9]+$/.test(text) || number < least || number > most
  ) {
    throw new Error(`${name} is not a whole number from ${least} to ${most}`);
  }
  return number;
}

export function setting(name: string, usual: number, least: number): number {
  return wholeNumber(name, Deno.env.get(name), usual, least, MAX_SEED);
}

/** `ALTAY_HISTORIES` and `ALTAY_SEED` change what a random test runs. It prints both. */
export function histories(name: string, usual: number) {
  const count = setting('ALTAY_HISTORIES', usual, 1);
  const random = crypto.getRandomValues(new Uint32Array(1))[0];
  const seed = setting('ALTAY_SEED', random, 0);
  console.log(`${name}: ${count} histories from seed ${seed}`);
  return { count, seed };
}

/**
 * Runs many histories, each with its own seed, and names the one that fails. Every lane works through
 * its share alone, at the same time as the others.
 */
export async function runHistories(
  name: string,
  usual: number,
  history: (random: Random, index: number, lane: number) => unknown,
  lanes = 1,
): Promise<void> {
  const { count, seed } = histories(name, usual);
  let next = 0;
  const work = async (lane: number) => {
    while (next < count) {
      const index = next++;
      try {
        await history(new Random(seedAt(seed, index)), index, lane);
      } catch (error) {
        next = count;
        throw new Error(`${name}: seed ${seedAt(seed, index)} fails`, {
          cause: error,
        });
      }
    }
  };
  const all = Array.from({ length: lanes }, (_, lane) => work(lane));
  const ends = await Promise.allSettled(all);
  for (const end of ends) if (end.status === 'rejected') throw end.reason;
}
