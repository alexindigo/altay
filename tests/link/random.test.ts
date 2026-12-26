// Random runs of the whole exchange with real stores. `ALTAY_HISTORIES` and `ALTAY_SEED` change how many and which.
// `simulate.ts` runs many of them, and shortens one that fails.
import { runHistories } from '../store/random.ts';
import { dropTemplate } from './node.ts';
import { replay, simulate } from './simulate.ts';
import { makeSteps } from './steps.ts';

const STEPS = 80;

for (const stress of [false, true]) {
  const name = stress ? 'link under stress' : 'link';
  Deno.test(`random runs: ${name}`, async () => {
    await runHistories(name, 15, async (random) => {
      const seed = random.below(1e9);
      const { failures, story } = await simulate(
        seed,
        makeSteps(seed, STEPS, stress),
      );
      if (failures.length === 0) return;
      const [{ code, detail }] = failures;
      throw new Error(
        `simulate.ts ${
          replay(seed, STEPS, stress)
        }: ${code}: ${detail}\n${story}`,
      );
    });
    dropTemplate();
  });
}
