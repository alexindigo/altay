// The random steps, as plain values, so that a failing run can be repeated and shortened. From the model.

export type Step = {
  op: string;
  a: number;
  b: number;
  c: number;
  t: number;
};

type Weighted = readonly [string, number][];

const OFTEN: Weighted = [
  ['edit', 16],
  ['remove', 6],
  ['invite', 4],
  ['sync', 16],
  ['switch', 7],
  ['link', 4],
  ['deliver', 26],
  ['burst', 7],
  ['saving', 2],
];
const RARE: Weighted = [
  ['move', 4],
  ['props', 3],
  ['repeat', 4],
  ['drop', 3],
  ['timeout', 3],
  ['crash', 4],
  ['strike', 4],
  ['addDevice', 3],
  ['removeDevice', 2],
  ['access', 3],
  ['addCollection', 2],
  ['removeCollection', 1],
  ['key', 3],
  ['jump', 2],
  ['cleanup', 3],
  ['undo', 3],
  ['space', 3],
];
/** Steps after which something may be lost for good. */
const LOSS: Weighted = [
  ['backup', 4],
  ['restore', 3],
  ['replace', 1],
  ['unpair', 1],
  ['invalid', 2],
];
/** Frequent under stress. `cut` interrupts a full exchange. */
const STRESS: Weighted = [
  ['backup', 9],
  ['restore', 7],
  ['replace', 3],
  ['access', 10],
  ['cut', 14],
];

/** Conflicts are made more often, and Home deletes them (7.5). A full exchange can begin without a reason. */
const CLEARS: Weighted = [
  ['clear', 10],
  ['clash', 10],
  ['exchange', 4],
  ['forge', 4],
];

/** Somebody controls the Facade and says that Home was rolled back. The admin answers late, wrongly or never. */
const LIES: Weighted = [
  ['lie', 6],
  ['answer', 6],
];

/** mulberry32. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

/** Two of five runs have no `LOSS` step at all. */
export function makeSteps(seed: number, count: number, stress = false): Step[] {
  const next = random(seed ^ 0x5bd1e995);
  const share = next() % 5;
  let ops = [...OFTEN];
  for (const one of RARE) {
    const on = share % 2 === 0 ? next() % 4 === 0 : next() % 2 === 0;
    if (on) ops.push(one);
  }
  for (const one of LOSS) {
    const on = next() % 2 === 0;
    if (on && share > 1) ops.push(one);
  }
  if (stress) {
    const names = STRESS.map(([op]) => op);
    ops = [...ops.filter(([op]) => !names.includes(op)), ...STRESS];
  }
  ops.push(...CLEARS, ...LIES);
  const total = ops.reduce((sum, [, weight]) => sum + weight, 0);
  return Array.from({ length: count }, () => {
    let at = next() % total;
    const op = ops.find(([, weight]) => (at -= weight) < 0)![0];
    const [a, b, c, t] = Array.from({ length: 4 }, () => next() % 1024);
    return { op, a, b, c, t };
  });
}

/** Leaves steps out as long as the run still fails. */
export async function shrink(
  steps: readonly Step[],
  fails: (steps: readonly Step[]) => Promise<boolean>,
): Promise<Step[]> {
  let best = [...steps];
  for (let size = Math.ceil(best.length / 2); size >= 1;) {
    let smaller = false;
    for (let i = 0; i + size <= best.length;) {
      const less = [...best.slice(0, i), ...best.slice(i + size)];
      if (await fails(less)) {
        best = less;
        smaller = true;
      } else i += size;
    }
    if (size > 1) size >>= 1;
    else if (!smaller) break;
  }
  return best;
}
