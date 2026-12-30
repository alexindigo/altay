// Random runs: deno run model/run.ts --runs 200000 --steps 80 --seed 1
//   --visits      Home checks in from time to time, instead of having a call open
//   --clears      conflicts are cleared, refused edits kept, false marks sent
//   --stress      restores, new Facades and broken exchanges are frequent
//   --shorten     half of the phones shorten their ETags
//   --mutation n  breaks rule n, see mutations.ts
//   --without a,b leaves out these steps
//   --shrink n    how many failing runs are shortened per check
//   --print n     how many of them are printed step by step

import type { Mutation } from './choose.ts';
import {
  type Config,
  type Failure,
  makeSteps,
  OPS,
  type Step,
  World,
} from './world.ts';

export function simulate(
  config: Config,
  steps: readonly Step[],
  trace = false,
): World {
  const w = new World(config);
  if (trace) w.trace = [];
  w.run(steps);
  return w;
}

export function failsWith(
  config: Config,
  steps: readonly Step[],
  code: string,
): boolean {
  const w = simulate(config, steps);
  return w.failures.some((f) => f.code === code);
}

/** Removes steps as long as the run still fails in the way that matters. */
export function shrink(
  steps: readonly Step[],
  fails: (steps: readonly Step[]) => boolean,
): Step[] {
  let best = [...steps];
  for (let size = best.length >> 1; size >= 1;) {
    let smaller = false;
    for (let i = 0; i + size <= best.length;) {
      const less = [...best.slice(0, i), ...best.slice(i + size)];
      if (fails(less)) {
        best = less;
        smaller = true;
      } else i += size;
    }
    if (size > 1) size >>= 1;
    else if (!smaller) break;
  }
  return best;
}

function flag(name: string, fallback: string): string {
  const i = Deno.args.indexOf(`--${name}`);
  return i < 0 ? fallback : Deno.args[i + 1] ?? fallback;
}

/** A whole number, or an error: otherwise a typing mistake finds no failure. */
function count(name: string, fallback: number, least = 0): number {
  const text = flag(name, String(fallback));
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < least) {
    throw new Error(
      `--${name} needs a whole number from ${least}, not ${text}`,
    );
  }
  return value;
}

/** Counts per check, apart for runs that can lose something and others. */
class Tally {
  readonly codes = new Map<string, [number, number]>();
  readonly runs = [0, 0];
  readonly failed = [0, 0];

  add(w: World, list: readonly Failure[]): void {
    const c = w.losses.size > 0 ? 1 : 0;
    this.runs[c]++;
    if (list.length > 0) this.failed[c]++;
    for (const { code } of list) {
      const n = this.codes.get(code) ?? [0, 0];
      n[c]++;
      this.codes.set(code, n);
    }
  }

  print(title: string): void {
    console.log(
      `${title} (runs without / with restore, rejection, lost Facade)`,
    );
    const sum = (n: readonly number[]) => n[0] + n[1];
    for (
      const [code, n] of [...this.codes].sort((a, b) => sum(b[1]) - sum(a[1]))
    ) console.log(`  ${n[0]} / ${n[1]} ${code}`);
    console.log(
      `  failing: ${this.failed[0]} of ${this.runs[0]} / ` +
        `${this.failed[1]} of ${this.runs[1]}`,
    );
  }
}

interface Shape {
  seed: number;
  steps: Step[];
  n: number;
}

function main(): void {
  const runs = count('runs', 1000, 1);
  const length = count('steps', 80, 1);
  const first = count('seed', 1);
  const mutation: Mutation = count('mutation', 0);
  const without = new Set(flag('without', '').split(',').filter(Boolean));
  const limit = count('shrink', 4);
  const shorten = Deno.args.includes('--shorten');
  const stress = Deno.args.includes('--stress');
  const clears = Deno.args.includes('--clears');
  const visits = Deno.args.includes('--visits');
  for (const op of without) {
    if (!OPS.includes(op)) throw new Error(`unknown step ${op}`);
  }
  const counts = new Map<string, number>();
  const shapes = new Map<string, Shape>();
  const seenCodes = new Map<string, number>();
  const checks = new Tally();
  for (let seed = first; seed < first + runs; seed++) {
    const config: Config = { seed, mutation, shorten, clears, visits };
    const steps = makeSteps(
      seed,
      length,
      (op) => !without.has(op),
      stress,
      clears,
    );
    let w: World;
    try {
      w = simulate(config, steps);
    } catch (error) {
      console.log(`seed ${seed}: the model itself failed`);
      throw error;
    }
    for (const [what, n] of w.counts) {
      counts.set(what, (counts.get(what) ?? 0) + n);
    }
    checks.add(w, w.failures);
    for (const { code } of w.failures) {
      const n = (seenCodes.get(code) ?? 0) + 1;
      seenCodes.set(code, n);
      if (n > limit) continue;
      const small = shrink(steps, (x) => failsWith(config, x, code));
      const shape = `${code} <- ${describeSteps(small)}`;
      const old = shapes.get(shape);
      if (!old) shapes.set(shape, { seed, steps: small, n: 1 });
      else {
        old.n++;
        if (small.length < old.steps.length) {
          old.steps = small;
          old.seed = seed;
        }
      }
    }
  }
  printShapes(
    shapes,
    { mutation, shorten, clears, visits },
    count('print', 2),
  );
  console.log('\nAllowed exceptions:');
  for (const [what, n] of [...counts].sort()) console.log(`  ${n} ${what}`);
  checks.print('Failing runs per check');
  const failed = checks.failed[0] + checks.failed[1];
  console.log(`${runs} runs, ${failed} failures`);
  if (failed > 0) Deno.exitCode = 1;
}

function describeSteps(steps: readonly Step[]): string {
  const n = new Map<string, number>();
  for (const { op } of steps) n.set(op, (n.get(op) ?? 0) + 1);
  const once = ['deliver', 'burst', 'edit', 'sync', 'invite', 'switch', 'link'];
  return [...n].sort().map(([op, k]) =>
    k > 1 && !once.includes(op) ? `${op}*${k}` : op
  ).join(' ') || 'nothing';
}

function printShapes(
  shapes: ReadonlyMap<string, Shape>,
  config: Omit<Config, 'seed'>,
  perCode: number,
): void {
  const printed = new Map<string, number>();
  const list = [...shapes].sort((a, b) =>
    a[1].steps.length - b[1].steps.length
  );
  for (const [shape, { seed, steps, n }] of list) {
    const code = shape.slice(0, shape.indexOf(' '));
    const done = printed.get(code) ?? 0;
    printed.set(code, done + 1);
    console.log(`\n=== ${shape} (${n} shortened, seed ${seed})`);
    if (done >= perCode) continue;
    const w = simulate({ seed, ...config }, steps, true);
    console.log(w.trace!.join('\n'));
  }
}

if (import.meta.main) main();
