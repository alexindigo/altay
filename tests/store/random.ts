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

/** `ALTAY_HISTORIES` and `ALTAY_SEED` change what a random test runs. It prints both. */
export function histories(name: string, usual: number) {
  const count = Number(Deno.env.get('ALTAY_HISTORIES') ?? usual);
  const chosen = Deno.env.get('ALTAY_SEED');
  const seed = chosen === undefined
    ? crypto.getRandomValues(new Uint32Array(1))[0]
    : Number(chosen);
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
        await history(new Random(seed + index), index, lane);
      } catch (error) {
        next = count;
        throw new Error(`${name}: seed ${seed + index} fails`, {
          cause: error,
        });
      }
    }
  };
  const all = Array.from({ length: lanes }, (_, lane) => work(lane));
  const ends = await Promise.allSettled(all);
  for (const end of ends) if (end.status === 'rejected') throw end.reason;
}
