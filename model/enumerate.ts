// Enumerated sequences: every message of an exchange, every way to break it
// there, something in between, every message of the next exchange, and every way
// to break that one.
// deno run model/enumerate.ts <start> [mutation]       start: 0 to 14

import { World } from './world.ts';

type Do = (w: World) => void;
type Sequence = readonly [
  at: number,
  first: string,
  between: string,
  then: number,
  second: string,
];
const P = 'p0';

function send(w: World, phone: number, name: string, uid?: string): void {
  w.clock += 1000;
  w.edit(w.phones[phone], P, name, uid);
  w.sync(w.phones[phone], P);
}

/** Without reading afterwards, so the phone does not see what is new. */
function put(w: World, phone: number, name: string, uid?: string): void {
  w.clock += 1000;
  w.edit(w.phones[phone], P, name, uid);
  w.sync(w.phones[phone], P, { read: false });
}

function erase(w: World, phone: number, name: string, read = true): void {
  w.clock += read ? 0 : 1000;
  w.erase(w.phones[phone], P, name);
  w.sync(w.phones[phone], P, { read });
}

function readAll(w: World): void {
  for (const p of w.phones) w.sync(p, P);
}

/** One phone edits twice without the link, the other once, later. */
function clash(w: World, loser: 0 | 1): void {
  w.setLink(false);
  put(w, loser, 'x');
  put(w, loser, 'x');
  w.phones[2].at = loser === 0 ? 'home' : 'facade';
  w.sync(w.phones[2], P); // has the version that will be cleared
  put(w, 1 - loser, 'x');
  w.setLink(true);
}

const BREAKS: Readonly<Record<string, Do>> = {
  none: () => {},
  link: (w) => (w.setLink(false), w.setLink(true)),
  crashHome: (w) => w.crash('home'),
  crashFacade: (w) => w.crash('facade'),
  restore0: (w) => w.restore(0),
  restore1: (w) => w.restore(1),
  restore2: (w) => w.restore(2),
  lose: (w) => (w.link.take(0), w.link.abandon()),
  late: (w) => w.link.abandon(),
  twice: (w) => {
    if (w.link.queue.length) w.link.queue.push(w.link.queue[0]);
  },
  replace: (w) => w.replaceFacade(),
};

/** For starts 0 to 5, about the exchange itself. */
const BETWEEN: Readonly<Record<string, Do>> = {
  nothing: () => {},
  edits: (w) => (send(w, 0, 'x'), send(w, 1, 'x')),
  phones: (w) => {
    w.sync(w.phones[1], 'p0');
    w.phones[1].at = 'home';
    w.phones[0].at = 'facade';
    for (const p of w.phones) w.sync(p, 'p0');
  },
  admin: (w) => {
    w.switchAccess(w.phones[1], 'p0');
    w.switchAccess(w.phones[2], 'p1');
    w.replaceKey('p0');
  },
  backup: (w) => w.backup(),
  remove: (w) => (w.removeCollection('p1'), w.removeDevice(w.phones[2])),
};

/** For the others, about cleared conflicts (7.5). */
const BETWEEN_CLEARING: Readonly<Record<string, Do>> = {
  nothing: () => {},
  clear: (w) => w.clear(0),
  edits: (w) => (put(w, 0, 'x'), put(w, 1, 'x')),
  deleteHome: (w) => erase(w, 0, 'x', false),
  deleteFacade: (w) => erase(w, 1, 'x', false),
  phones: (w) => {
    readAll(w);
    w.phones[1].at = 'home';
    w.phones[0].at = 'facade';
    put(w, 0, 'x');
    put(w, 1, 'x');
    readAll(w);
  },
  oldPhone: (w) => (put(w, 2, 'x'), w.sync(w.phones[2], P)),
  cleanUp: (w) => {
    w.jump(181);
    w.cleanUp('home');
    w.cleanUp('facade');
  },
};

const FIRST_CLEARING = 6;
const STARTS: readonly Do[] = [
  // 0: Home loses an edit and a deletion; the Facade has edits of its own.
  (w) => {
    w.backup();
    send(w, 0, 'y');
    w.calm();
    w.backup();
    erase(w, 0, 'x');
    w.calm();
    w.setLink(false);
    send(w, 1, 'y');
    w.backup();
    w.restore(0);
  },
  // 1: The Facade has cleaned up what Home still has.
  (w) => {
    erase(w, 0, 'x');
    w.calm();
    w.backup();
    send(w, 0, 'z');
    w.calm();
    w.jump(181);
    w.cleanUp('facade');
    w.calm();
    w.cleanUp('home');
    w.backup();
    w.setLink(false);
    w.restore(0);
  },
  // 2: Access taken and given in a run that is lost.
  (w) => {
    w.backup();
    w.switchAccess(w.phones[0], 'p1');
    w.addCollection('p2');
    w.calm();
    w.backup();
    w.switchAccess(w.phones[2], 'p0');
    w.calm();
    w.setLink(false);
    w.restore(0);
  },
  // 3: A new Facade.
  (w) => {
    w.setLink(false);
    send(w, 1, 'lost');
    w.replaceFacade();
    w.backup();
    w.switchAccess(w.phones[1], 'p1');
    w.backup();
  },
  // 4: Only edits of the Facade are lost at Home; nothing of Home's log is.
  (w) => {
    w.backup();
    send(w, 1, 'x');
    send(w, 1, 'q');
    w.calm();
    w.backup();
    erase(w, 1, 'q');
    w.calm();
    w.setLink(false);
    w.restore(0);
  },
  // 5: A bad edit is found during the exchange.
  (w) => {
    w.backup();
    send(w, 0, 'y');
    w.calm();
    w.backup();
    w.setLink(false);
    w.edit(w.phones[1], 'p0', 'x');
    w.sync(w.phones[1], 'p0', { read: false, invalid: true });
    w.restore(0);
  },
  // 6: cleared at Home, the Facade does not know it yet.
  (w) => {
    w.backup();
    clash(w, 1);
    w.calm();
    w.backup();
    w.setLink(false);
    w.clear(0);
    w.backup();
  },
  // 7: the same for a version of Home.
  (w) => {
    w.backup();
    clash(w, 0);
    w.calm();
    w.backup();
    w.setLink(false);
    w.clear(0);
    w.backup();
  },
  // 8: cleared at both, then Home is restored from when it was a conflict.
  (w) => {
    w.backup();
    clash(w, 1);
    w.calm();
    w.backup();
    w.clear(0);
    w.calm();
    w.backup();
    erase(w, 0, 'x', false);
    w.calm();
    w.setLink(false);
    w.restore(1);
  },
  // 9: the same from before the conflict.
  (w) => {
    w.setLink(false);
    put(w, 0, 'x');
    w.backup();
    w.setLink(true);
    clash(w, 0);
    w.calm();
    w.backup();
    w.clear(0);
    w.calm();
    w.backup();
    w.setLink(false);
    w.restore(0);
  },
  // 10: a new Facade.
  (w) => {
    clash(w, 1);
    w.calm();
    w.backup();
    w.clear(0);
    w.backup();
    w.setLink(false);
    w.replaceFacade();
    w.backup();
  },
  // 11: one UID under two names.
  (w) => {
    w.backup();
    w.setLink(false);
    put(w, 1, 'two', 'same');
    put(w, 1, 'two');
    put(w, 0, 'x2', 'same');
    w.setLink(true);
    w.calm();
    readAll(w);
    w.backup();
    w.setLink(false);
    w.clear(0);
    w.backup();
  },
  // 12: Home has the loser, but the Facade has not heard of the winner.
  (w) => {
    w.backup();
    clash(w, 1);
    const id = w.home.s.paths.get(P)!;
    for (let i = 0; i < 40; i++) {
      if (w.home.choice(id, 'x').conflicts.length > 0) break;
      w.link.queue = w.link.queue.filter((e) => e.body.kind !== 'push');
      w.deliver();
    }
    w.backup();
    w.setLink(false);
    w.clear(0);
    w.backup();
    put(w, 1, 'x');
  },
  // 13: a full exchange without a rollback, after a deletion that both know.
  (w) => {
    w.backup();
    clash(w, 1);
    w.calm();
    w.backup();
    w.clear(0);
    w.calm();
    w.backup();
    w.setLink(false);
    w.exchange();
  },
  // 14: a forged version over a good event is cleared at Home only.
  (w) => {
    put(w, 0, 'good');
    put(w, 0, 'good');
    w.calm();
    readAll(w);
    w.backup();
    w.forge(w.phones[1], P, 1); // of `x`
    w.calm();
    w.backup();
    w.setLink(false);
    w.clear(0);
    w.jump(100);
    w.backup();
  },
];

const start = Number(Deno.args[0]);
const mutation = Number(Deno.args[1] ?? 0);
if (!STARTS[start]) throw new Error('give a start from 0 to 14');
const clears = start >= FIRST_CLEARING;
const between = clears ? BETWEEN_CLEARING : BETWEEN;

function build(trace: boolean): World {
  const w = new World({ seed: 1, plain: true, mutation, clears });
  if (trace) w.trace = [];
  if (clears) put(w, 0, 'x');
  else send(w, 0, 'x');
  w.phones[1].at = 'facade';
  w.calm();
  readAll(w);
  w.calm();
  STARTS[start](w);
  w.setLink(true);
  return w;
}

/** Delivers `n` messages; false if the exchange was over before that. */
function go(w: World, n: number): boolean {
  for (let i = 0; i < n; i++) {
    const over = clears ? w.link.quiet() : w.link.phase === 'normal' && i > 0;
    if (over) return false;
    w.deliver();
  }
  return true;
}

function play([at, first, middle, then, second]: Sequence, trace = false) {
  const w = build(trace);
  const inside = go(w, at);
  BREAKS[first](w);
  between[middle](w);
  const more = go(w, then);
  BREAKS[second](w);
  w.settle();
  return { w, inside, more };
}

let count = 0;
const bad = new Map<string, { n: number; first: string }>();

function judge(sequence: Sequence, w: World): void {
  count++;
  for (const { code } of w.failures) {
    const known = bad.get(code);
    if (known) known.n++;
    else {
      const first = JSON.stringify(sequence);
      bad.set(code, { n: 1, first });
      console.log(`\n=== ${code} ${first}`);
      console.log(play(sequence, true).w.trace!.join('\n'));
    }
  }
}

/** All sequences that break the exchange `first` after `at` messages. */
function continueFrom(at: number, first: string, middle: string): boolean {
  for (const second of Object.keys(BREAKS)) {
    for (let then = 0, more = true; more && then < 40; then++) {
      const sequence = [at, first, middle, then, second] as const;
      const result = play(sequence);
      judge(sequence, result.w);
      if (!result.inside) return false;
      more = result.more;
    }
  }
  return true;
}

for (const first of Object.keys(BREAKS)) {
  for (const middle of Object.keys(between)) {
    for (let at = 0; at < 40 && continueFrom(at, first, middle); at++);
  }
}
console.log(`start ${start}, mutation ${mutation}: ${count} sequences`);
for (const [code, { n, first }] of bad) {
  console.log(`  ${n} ${code}, first ${first}`);
}
if (bad.size > 0) Deno.exitCode = 1;
