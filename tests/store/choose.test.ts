import { assert, assertEquals } from '@std/assert';
import {
  best,
  candidatesOf,
  choose,
  chooseVisible,
  compareVersions,
  type Held,
} from '#altay/store/choose.ts';
import { type Random, runHistories } from './random.ts';

function version(rev: string, change: Partial<Held> = {}): Held {
  return {
    object: 'x',
    rev,
    mark: `mark ${rev}`,
    kind: 'item',
    time: 0,
    uidTag: null,
    replaces: [],
    ...change,
  };
}

Deno.test('an item beats a deletion, then the later time, then the higher position', () => {
  const item = version('a.1', { time: 1 });
  const deletion = version('b.2', { time: 9, kind: 'deleted' });
  assert(compareVersions(item, deletion) > 0);
  assert(compareVersions(deletion, item) < 0);
  assert(compareVersions(version('a.1', { time: 2 }), item) > 0);
  assert(compareVersions(version('a.10'), version('a.9')) < 0);
  assertEquals(compareVersions(item, item), 0);
});

Deno.test('the best of nothing is null', () => {
  assertEquals(best([]), null);
  assertEquals(best([version('a.1'), version('a.2')])?.rev, 'a.2');
});

Deno.test('a revision is replaced from another object too, but not by itself', () => {
  const old = version('a.1');
  const renamed = version('a.2', { object: 'y', replaces: [old.mark] });
  const odd = version('a.3', { object: 'z', replaces: ['mark a.3'] });
  assertEquals(candidatesOf([old, renamed, odd]), [renamed, odd]);
});

Deno.test('what the mark of a deleted conflict names stays replaced', () => {
  const [one, two] = [version('a.1'), version('a.2')];
  assertEquals(candidatesOf([one, two], [two.mark, 'mark of a lost one']), [
    one,
  ]);
  assertEquals(choose([one, two], [two.mark]).conflicts, []);
});

Deno.test('only properties replace properties, and one version of them always wins', () => {
  const props = (rev: string, change: Partial<Held> = {}) =>
    version(rev, { object: 'p', kind: 'props', ...change });
  const wins = (held: Held[], cleared: string[] = []) =>
    choose(held, cleared).visible.get('p')?.rev;
  const good = props('a.1', { time: 5 });
  const event = version('b.1', { replaces: [good.mark] });
  const gone = version('b.2', { kind: 'deleted', replaces: [good.mark] });
  assertEquals(wins([good, event, gone]), 'a.1');
  const newer = props('a.2', { replaces: [good.mark] });
  assertEquals(wins([good, newer, event]), 'a.2');
  // A mark names all of them, or two of them name each other.
  assertEquals(wins([good, newer], [good.mark, newer.mark]), 'a.2');
  const one = props('b.3', { replaces: [good.mark, 'mark b.4'] });
  const two = props('b.4', { replaces: [good.mark, 'mark b.3'] });
  assertEquals(wins([good, one, two]), 'a.1');
  assertEquals(choose([good, one, two]).conflicts, []);
});

Deno.test('of several items with one UID only the best is visible', () => {
  const one = version('a.1', { uidTag: 'u', time: 1 });
  const two = version('a.2', { uidTag: 'u', object: 'y' });
  const other = version('a.3', { object: 'z' });
  const gone = version('a.4', { object: 'w', kind: 'deleted' });
  const { visible, hidden } = chooseVisible([one, two, other, gone]);
  assertEquals([...visible.keys()].sort(), ['x', 'z']);
  assertEquals(hidden, [two]);
});

Deno.test('a losing item is a conflict and a losing deletion is not', () => {
  const winner = version('a.1', { time: 5 });
  const loser = version('b.1');
  const deletion = version('b.2', { kind: 'deleted', time: 9 });
  const { shown, conflicts } = choose([loser, deletion, winner]);
  assertEquals(shown.get('x'), winner);
  assertEquals(conflicts, [loser]);
});

/** Slow and obvious: the sentences of 7.2 and 7.3 one after the other. */
function reference(held: Held[]) {
  const shown = new Map<string, string>();
  const visible: string[] = [];
  const conflicts: string[] = [];
  const winners: Held[] = [];
  const beats = (a: Held, b: Held) => {
    if ((a.kind === 'deleted') !== (b.kind === 'deleted')) {
      return b.kind === 'deleted';
    }
    return a.time !== b.time ? a.time > b.time : a.rev > b.rev;
  };
  for (const object of new Set(held.map((r) => r.object))) {
    const candidates = held.filter((r) =>
      r.object === object &&
      !held.some((s) => s !== r && s.replaces.includes(r.mark))
    );
    const winner = candidates.find((r) =>
      candidates.every((s) => s === r || beats(r, s))
    );
    if (winner === undefined) continue;
    winners.push(winner);
    shown.set(object, winner.rev);
    for (const r of candidates) {
      if (r !== winner && r.kind !== 'deleted') conflicts.push(r.rev);
    }
  }
  for (const r of winners) {
    if (r.kind === 'deleted') continue;
    const same = winners.filter((s) =>
      s !== r && s.kind !== 'deleted' && s.uidTag !== null &&
      s.uidTag === r.uidTag
    );
    if (same.every((s) => beats(r, s))) visible.push(r.rev);
  }
  return summary(shown, visible, conflicts);
}

function summary(
  shown: Map<string, string>,
  visible: string[],
  conflicts: string[],
) {
  return {
    shown: [...shown].map(([object, rev]) => `${object} ${rev}`).sort(),
    visible: visible.sort(),
    conflicts: conflicts.sort(),
  };
}

function summaryOf(held: Held[]) {
  const { shown, visible, hidden, conflicts } = choose(held);
  const live = [...shown.values()].filter((r) => r.kind !== 'deleted');
  assertEquals(visible.size + hidden.length, live.length);
  return summary(
    new Map([...shown].map(([object, { rev }]) => [object, rev])),
    [...visible.values()].map(({ rev }) => rev),
    conflicts.map(({ rev }) => rev),
  );
}

function randomHistory(random: Random): Held[] {
  const held: Held[] = [];
  const length = 1 + random.below(14);
  for (let i = 0; i < length; i++) {
    const rev = `${random.pick(['a', 'b'])}.${i}`;
    const known = random.shuffled(held).slice(0, random.below(4));
    const replaces = new Set(
      known.flatMap((r) =>
        random.chance(70) ? [r.mark, ...r.replaces] : [r.mark]
      ),
    );
    if (random.chance(10)) replaces.add('mark of a lost one');
    const kind = random.chance(25) ? 'deleted' : 'item';
    held.push(version(rev, {
      object: random.pick(['x', 'y', 'z']),
      kind,
      time: random.below(4),
      uidTag: kind === 'deleted' ? null : random.pick(['u', 'v', null]),
      replaces: [...replaces],
    }));
  }
  return held;
}

Deno.test('choose agrees with the reference, in every order of arrival', async () => {
  await runHistories('choose', 20000, (random) => {
    const held = randomHistory(random);
    const expected = reference(held);
    assertEquals(summaryOf(held), expected);
    for (let i = 0; i < 3; i++) {
      assertEquals(summaryOf(random.shuffled(held)), expected);
    }
  });
});
