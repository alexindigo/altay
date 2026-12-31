// The pure rules of the link: positions, pages, access after a rollback, and what follows a failure.
import { assert, assertEquals, assertThrows } from '@std/assert';
import type { KeyringEntry } from '#altay/contract/revision.ts';
import {
  beginsAgain,
  pauseAfter,
  type Reaction,
  reactTo,
  StartAgain,
} from '#altay/link/failure.ts';
import { LinkError, LinkFailure } from '#altay/net/link-error.ts';
import { parseCursor, splitCursor, withEnd } from '#altay/store/link/aside.ts';
import {
  processedUpTo,
  rolledBack,
  runsContain,
  seqOf,
} from '#altay/store/link/cuts.ts';
import {
  accessIn,
  decideAccess,
  entriesFor,
  freePath,
  type Known,
  sameEntries,
  takeRoots,
} from '#altay/store/link/decide.ts';
import { Budget } from '#altay/store/link/limits.ts';
import { requireOrder } from '#altay/store/link/link-store.ts';
import { UnexpectedRollback } from '#altay/store/link/exchange.ts';
import { StorageFullError } from '#altay/store/store.ts';
import { newEntry } from '../store/setup.ts';
import { replay } from './simulate.ts';
import { shrink, type Step } from './steps.ts';

const A = 'a'.repeat(26);
const B = 'e'.repeat(26);
const RUNS = [{ run: A, first: 1, last: 5 }, { run: B, first: 6, last: 9 }];

Deno.test('a run table contains exactly its positions', () => {
  assert(runsContain(RUNS, null));
  assert(runsContain(RUNS, `${A}.5`));
  assert(!runsContain(RUNS, `${A}.6`));
  assert(!runsContain(RUNS, `${B}.5`));
  assert(runsContain(RUNS, `${B}.6`));
  assertEquals([seqOf(null), seqOf(`${B}.7`)], [0, 7]);
  assertThrows(() => seqOf('nonsense'));
});

Deno.test('a node was rolled back when it lacks or forgot what the peer knows', () => {
  const side = { runs: RUNS, processed: `${B}.7`, confirmed: null };
  const theirs = { runs: [], processed: `${B}.9`, confirmed: `${B}.7` };
  assert(!rolledBack(side, theirs));
  assert(rolledBack(side, { ...theirs, processed: `${B}.10` }));
  assert(rolledBack(side, { ...theirs, confirmed: `${B}.8` }));
  assert(rolledBack({ ...side, processed: null }, theirs));
  assert(!rolledBack(side, { ...theirs, processed: null, confirmed: null }));
});

Deno.test('a cut covers the runs before it', () => {
  assertEquals(processedUpTo(null, RUNS), []);
  assertEquals(processedUpTo(`${B}.7`, RUNS), [
    `${B}.7`,
    `${A}.5`,
    `${B}.7`,
  ]);
  assertEquals(processedUpTo(`${A}.3`, RUNS), [`${A}.3`, `${A}.3`]);
});

Deno.test('a page takes what fits, and always one thing', () => {
  const few = new Budget({ bytes: 1e6, items: 2 });
  assertEquals([few.take(1), few.take('x', 0), few.take(1), few.take(1)], [
    true,
    true,
    true,
    false,
  ]);
  const small = new Budget({ bytes: 1100, items: 9 });
  assert(small.take('x'.repeat(5000)));
  assert(!small.take('x'));
  const exact = new Budget({ bytes: 1024 + 6, items: 9 });
  assert(exact.take('abc'), 'five characters and a comma');
  assert(!exact.take(''));
});

Deno.test('a cursor carries where the pages of a full exchange end', () => {
  const end = { id: 40, count: 38, seq: 77 };
  for (const place of ['d.0', 'r.12', 'e.3']) {
    assertEquals(splitCursor(withEnd(place, end)), { place, end });
    assertEquals(splitCursor(withEnd(place, null)), { place, end: null });
  }
  assertEquals(splitCursor(null), { place: null, end: null });
  for (
    const wrong of ['r.1~', 'r.1~2.3', 'r.1~2.3.x', 'r.1~2.3.4.5', '~1.2.3~4']
  ) {
    assertThrows(() => splitCursor(wrong), TypeError);
  }
});

Deno.test('a cursor names a device, a revision, a refused edit or a mark', () => {
  assertEquals(parseCursor(null), { kind: 'd', device: '' });
  assertEquals(parseCursor(`d.${A}`), { kind: 'd', device: A });
  assertEquals(parseCursor('r.12'), { kind: 'r', id: 12 });
  assertEquals(parseCursor('e.3'), { kind: 'e', seq: 3 });
  assertEquals(parseCursor(`c.${A}.7`), { kind: 'c', rev: `${A}.7` });
  assertEquals(parseCursor('c.'), { kind: 'c', rev: '' });
  const wrongMarks = ['c', `c.${A}`, `c.${A}.x`, 'c.7'];
  for (
    const wrong of ['', 'r.', 'r.x', 'x.1', 'r.1 OR 1', 'd', ...wrongMarks]
  ) {
    assertThrows(() => parseCursor(wrong), TypeError);
  }
});

Deno.test('a page of a log is in order and each revision at its own position', () => {
  const entry = (at: string) => ({ at, type: 'started' }) as const;
  const page = {
    entries: [entry(`${A}.2`), entry(`${B}.6`)],
    through: `${B}.6`,
  };
  requireOrder(`${A}.1`, page);
  requireOrder(null, { entries: [], through: null });
  assertThrows(() => requireOrder(`${A}.2`, page), TypeError);
  assertThrows(() => requireOrder(null, { ...page, through: `${A}.2` }));
  const [first, second] = page.entries;
  assertThrows(() => requireOrder(null, { ...page, entries: [second, first] }));
});

Deno.test('access after a rollback follows the table of 10.1', () => {
  const both = { knew: new Set([A]), has: new Set([A]) };
  const none = { knew: new Set<string>(), has: new Set<string>() };
  const read = new Map([[A, 'read' as const]]);
  const write = new Map([[A, 'write' as const]]);
  const nothing = new Map();
  const result = (...args: Parameters<typeof decideAccess>) =>
    decideAccess(...args)[0]?.result;
  assertEquals(result(write, write, both), 'write');
  assertEquals(result(read, write, both), 'read', 'the lower one');
  assertEquals(result(write, read, both), 'read', 'the lower one');
  assertEquals(result(write, nothing, none), 'write', 'case 2');
  assertEquals(result(write, nothing, both), null, 'case 4');
  assertEquals(result(nothing, read, none), 'read', 'case 3');
  assertEquals(result(nothing, read, both), null, 'case 4');
  assertEquals(decideAccess(write, nothing, both), [
    { collection: A, home: 'write', facade: null, result: null },
  ]);
});

Deno.test('missing roots go to the end of the list, for known and unknown collections', () => {
  const entry = newEntry('work');
  const [old] = entry.seals;
  const own = { key: A, root: 'own' };
  const known = new Map<string, Known>([[entry.id, {
    ...entry,
    seals: [old, own],
  }]]);
  const lost = { key: B, root: 'lost' };
  const other = newEntry('other');
  takeRoots(known, [{ ...entry, seals: [old, lost] }, other]);
  assertEquals(known.get(entry.id)!.seals, [old, own, lost]);
  assertEquals(known.get(other.id)!.path, 'other');
  assertEquals(known.get(other.id)!.seals, other.seals);
});

Deno.test('a keyring is compared by collections, paths, access and roots', () => {
  const [a, b] = [newEntry('a'), newEntry('b')];
  const same = (other: KeyringEntry[]) => sameEntries([a, b], other);
  assert(same([b, a]));
  assert(!same([a]));
  assert(!same([a, { ...b, access: 'read' }]));
  assert(!same([a, { ...b, path: 'c' }]));
  assert(!same([a, { ...b, seals: [...b.seals, { key: A, root: '' }] }]));
  const access = accessIn([a, b], new Set([a.id]));
  assertEquals([...access], [[b.id, 'write']]);
  assertEquals(entriesFor(access, new Map([[b.id, b]])), [b]);
});

Deno.test('a path that is taken gets a suffix, and stays short enough', () => {
  assertEquals(freePath('work', () => false, () => 'x'), 'work');
  const taken = new Set(['work', 'work-aaaaaaaa']);
  const ends = ['aaaaaaaa', 'bbbbbbbb'];
  const free = freePath('work', (p) => taken.has(p), () => ends.shift()!);
  assertEquals(free, 'work-bbbbbbbb');
  const long = 'p'.repeat(64);
  const short = freePath(long, (p) => p === long, () => 'cccccccc');
  assertEquals(short.length, 64);
});

Deno.test('shortening a failing run also tries to leave out the last step', async () => {
  const step = (op: string) => ({ op, a: 0, b: 0, c: 0, t: 0 });
  const always = () => Promise.resolve(true);
  const needs = (steps: readonly Step[]) =>
    Promise.resolve(steps.some(({ op }) => op === 'x'));
  assertEquals(await shrink([step('x')], always), []);
  assertEquals(await shrink([], always), []);
  const some = ['a', 'x', 'b', 'c'].map(step);
  assertEquals(await shrink(some, needs), [step('x')]);
});

Deno.test('a run that fails says how to repeat it', () => {
  assertEquals(replay(7, 80, false), '--runs 1 --steps 80 --seed 7');
  assertEquals(replay(7, 80, true), '--runs 1 --steps 80 --seed 7 --stress');
});

Deno.test('each failure leads to what the table of 8.4 says', () => {
  const minute = 60_000;
  const cases: [unknown, Reaction][] = [
    [new LinkError('unauthorized'), { problem: 'refused', pause: null }],
    [new LinkError('version_unsupported'), { problem: 'version', pause: null }],
    [new LinkError('bad_request'), { problem: 'failed', pause: null }],
    [new LinkError('hello_needed'), { problem: null, pause: 5000 }],
    [new LinkError('full_needed'), { problem: null, pause: 5000 }],
    [new LinkError('storage_full'), { problem: 'facade-full', pause: minute }],
    [new LinkError('internal'), { problem: 'failed', pause: 5000 }],
    [new StorageFullError(), { problem: 'home-full', pause: minute }],
    [new LinkFailure('no_address'), { problem: 'no-address', pause: null }],
    [new LinkFailure('wrong_peer'), { problem: 'wrong-server', pause: 5000 }],
    [new LinkFailure('unreachable'), { problem: null, pause: 5000 }],
    [new LinkFailure('bad_answer'), { problem: 'failed', pause: 5000 }],
    [new StartAgain(), { problem: null, pause: 5000 }],
    [new UnexpectedRollback(), {
      problem: 'unexpected-rollback',
      pause: 5000,
    }],
    [new Error('a defect'), { problem: 'failed', pause: 5000 }],
  ];
  for (const [error, reaction] of cases) {
    assertEquals(reactTo(error, 1), reaction, String(error));
  }
  const pauses = [1, 2, 3, 4, 5].map(pauseAfter);
  assertEquals(pauses, [5000, 15_000, minute, 5 * minute, 5 * minute]);
  const again = cases.map(([error]) => error).filter(beginsAgain);
  assertEquals(again.map((error) => (error as Error).message), [
    'the session has ended',
    'a full exchange is needed',
    'both have to begin again',
  ]);
});
