// Random runs of the whole exchange. From the command line, for many of them:
// deno run -A tests/link/simulate.ts --runs 1000 --steps 80 --seed 1 [--stress] [--shrink]
import { dropTemplate } from './node.ts';
import { makeSteps, shrink, type Step } from './steps.ts';
import { type Failure, World } from './world.ts';

export type Run = {
  failures: Failure[];
  counts: Map<string, number>;
  fullExchanges: number;
  story: string;
};

export async function simulate(
  seed: number,
  steps: readonly Step[],
): Promise<Run> {
  const w = await World.create({ seed });
  try {
    await w.run(steps);
  } catch (error) {
    w.fail('0-harness', String((error as Error).stack));
  }
  await w.close();
  return {
    failures: w.failures,
    counts: w.counts,
    fullExchanges: w.network.fullExchanges,
    story: w.story(),
  };
}

/** The shortest steps that fail in the same way. */
export function shorten(
  seed: number,
  steps: readonly Step[],
  code: string,
): Promise<Step[]> {
  return shrink(steps, async (less) => {
    const { failures } = await simulate(seed, less);
    return failures.some((one) => one.code === code);
  });
}

/** The arguments that repeat one run. */
export function replay(seed: number, steps: number, stress: boolean): string {
  return `--runs 1 --steps ${steps} --seed ${seed}${stress ? ' --stress' : ''}`;
}

function flag(name: string, fallback: number): number {
  const at = Deno.args.indexOf(`--${name}`);
  return at < 0 ? fallback : Number(Deno.args[at + 1]);
}

async function main(): Promise<void> {
  const [runs, length, first] = [
    flag('runs', 100),
    flag('steps', 80),
    flag('seed', 1),
  ];
  const stress = Deno.args.includes('--stress');
  const counts = new Map<string, number>();
  let failed = 0;
  let exchanges = 0;
  for (let seed = first; seed < first + runs; seed++) {
    const steps = makeSteps(seed, length, stress);
    let run = await simulate(seed, steps);
    exchanges += run.fullExchanges;
    for (const [what, n] of run.counts) {
      counts.set(what, (counts.get(what) ?? 0) + n);
    }
    if (run.failures.length === 0) continue;
    failed++;
    const [{ code }] = run.failures;
    console.log(`seed ${seed} fails: ${run.failures.map((f) => f.code)}`);
    if (Deno.args.includes('--shrink')) {
      const less = await shorten(seed, steps, code);
      run = await simulate(seed, less);
      console.log(JSON.stringify(less));
    }
    console.log(run.story);
    if (Deno.args.includes('--first')) break;
  }
  for (const [what, n] of [...counts].sort()) console.log(`  ${n} ${what}`);
  console.log(
    `${runs} runs from seed ${first}, ${length} steps` +
      `${
        stress ? ', stress' : ''
      }: ${exchanges} full exchanges, ${failed} failures`,
  );
  dropTemplate();
  if (failed > 0) Deno.exitCode = 1;
}

if (import.meta.main) await main();
