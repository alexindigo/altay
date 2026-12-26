// Random runs of the whole exchange with real stores. `ALTAY_HISTORIES` and `ALTAY_SEED` change how many and which.
// `simulate.ts` runs many of them, and shortens one that fails.
import { runHistories } from '../store/random.ts';
import { dropTemplate } from './node.ts';
import { simulate } from './simulate.ts';
import { makeSteps } from './steps.ts';

for (const stress of [false, true]) {
  const name = stress ? 'link under stress' : 'link';
  Deno.test(`random runs: ${name}`, async () => {
    await runHistories(name, 15, async (random) => {
      const seed = random.below(1e9);
      const { failures, story } = await simulate(
        seed,
        makeSteps(seed, 80, stress),
      );
      if (failures.length === 0) return;
      const [{ code, detail }] = failures;
      throw new Error(
        `simulate.ts --seed ${seed}: ${code}: ${detail}\n${story}`,
      );
    });
    dropTemplate();
  });
}
