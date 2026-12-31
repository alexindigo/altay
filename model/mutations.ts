// Would the model notice a mistake? This breaks one rule at a time. It takes over
// a minute, so it is not part of `deno task test`: deno task model:rules
//
// A broken rule counts as detected only by steps that fail with it and have no
// failure at all without it, also after they were shortened. So a mistake in the
// design itself is never taken for a detection.

import type { Mutation } from './choose.ts';
import { makeSteps, World } from './world.ts';
import { failsWith, shrink, simulate } from './run.ts';

const RULES: Readonly<Record<number, string>> = {
  1: 'an edit replaces only the shown version',
  2: 'an edit on an unknown version also replaces everything held',
  3: 'a deletion can beat an edit',
  4: 'ties are broken by arrival order',
  5: 'hidden duplicates are not deleted with the visible item',
  6: '`processed` advances before the page is applied',
  7: 'the full exchange leaves out unconfirmed edits',
  8: 'removed device IDs are not remembered',
  9: 'a read with an unseen position is answered at once',
  11: 'there is no `started` entry',
  12: '`push` goes out before the check of `hello`',
  13: 'a deleted object is removed revision by revision',
  15: 'a waiting read accepts a reply sent before the request',
  16: 'missing roots are only taken from a higher version',
  18: 'there is no `merged` entry',
  19: 'calls of an ended session count',
  20: 'a node uses a new key before `key-ready`',
  23: 'access from both records is added up',
  24: 'tokens with an earlier `view` are accepted',
  25: 'a path is used again',
  26: 'the ETag has no marks',
  27: '`replaces` counts only within one object',
  28: 'a removed deletion leaves what it replaced in other objects',
  29: 'a token older than a removed deletion is accepted',
  30: 'the decision of 10.1 stands after another rollback',
  31: 'pages of `all` are visible at once',
  33: '`rejected` comes only by `push`',
  34: 'a new run of the peer does not change `view`',
  35: 'clean-up without having caught up',
  36: '`merge` carries later edits',
  37: 'pages of `merge` take effect at once',
  39: '`this rollback` read as the first one',
  // 7.5. The first two are the rules one would try first.
  50: 'only the losing version is removed, as `rejected` does',
  51: 'what it had replaced goes too, but nothing is remembered',
  52: 'the ID is remembered, but not what it replaced',
  53: '`all` has no cleared conflicts',
  54: '`merge` has no cleared conflicts',
  55: 'a hidden version is cleared though its name has another conflict',
  56: 'a version is cleared before the peer has it',
  57: '11.2 does not know a cleared version',
  58: 'every token is refused after a clearing',
  59: 'the days count from the age of the version',
  61: 'the marks of what a cleared version had replaced are not kept',
  64: 'Home takes every mark in `all`',
  65: 'Home ignores the marks in `all` also after a rollback',
  66: 'Home takes the list of a mark that it has already',
  67: 'a `resume` that arrives again is applied again',
  68: 'tokens of Home still name the log of a replaced Facade',
  69: 'what a cleared version had replaced goes at once',
  70: 'what a cleared version had replaced never goes',
  71: 'every token is refused when the last of it goes',
  72: 'the 180 days count from the time that a cleared version states',
  73: 'an object with an old deletion goes, though its event was just replaced',
  74: 'the days of the history count only from what replaces a version',
  75: 'what a mark names later counts from the cleared version too',
  76: 'a new version gets a position that a forged one names',
  77: 'a node forgets which positions a version named that it cleaned up',
  78: 'an event can replace the properties of its calendar',
  79: 'no properties are shown when each version of them is replaced',
  80: 'the clean-up takes properties for the sake of an event',
};

const LIMIT = 60_000;
/** Where to begin, for what the first seeds do not find. It saves a minute. */
const FIRST: Readonly<Record<number, number>> = { 35: 48_000, 37: 7_000 };

/** A backup made after Home noticed the rollback, before it has the data. */
function backupDuringImport(mutation: Mutation): World {
  const w = new World({ seed: 1, mutation, plain: true });
  w.trace = [];
  const [phone] = w.phones;
  w.calm();
  w.backup();
  w.edit(phone, 'p0', 'x');
  w.sync(phone, 'p0');
  w.calm();
  w.restore();
  w.setLink(false);
  w.setLink(true);
  for (let i = 0; i < 20 && w.link.phase !== 'all'; i++) w.deliver();
  w.backup();
  w.calm();
  w.restore(1);
  w.setLink(false);
  w.settle();
  return w;
}

/** Phone 0 at Home, phone 1 at the Facade, and a backup of the start. */
function begin(mutation: Mutation, clears = false): World {
  const w = new World({ seed: 1, mutation, plain: true, clears });
  w.trace = [];
  w.phones[1].at = 'facade';
  w.calm();
  w.backup();
  return w;
}

/** Home gets an edit, which the Facade has and the backup has not. */
function editAfterBackup(w: World): void {
  w.edit(w.phones[0], 'p0', 'z');
  w.sync(w.phones[0], 'p0');
  w.calm();
  w.setLink(false);
}

function until(w: World, phase: string): void {
  for (let i = 0; i < 80 && w.link.phase !== phase; i++) w.deliver();
}

/** A hidden duplicate is deleted with the visible item, and both expire. */
function expiredDuplicate(mutation: Mutation): World {
  const w = begin(mutation);
  const [h, f] = w.phones;
  w.setLink(false);
  w.edit(f, 'p0', 'two', 'same');
  w.sync(f, 'p0');
  w.clock += 1000;
  w.edit(h, 'p0', 'one', 'same');
  w.sync(h, 'p0');
  w.setLink(true);
  w.calm();
  w.erase(h, 'p0', 'one');
  w.sync(h, 'p0');
  w.calm();
  w.clock += 1000;
  for (const role of ['home', 'facade'] as const) w.link.catchUp(role);
  w.calm();
  w.jump(181);
  for (const role of ['home', 'facade'] as const) w.cleanUp(role);
  w.settle();
  return w;
}

/** A phone refreshes at Home between two pages of `all`, then a restore. */
function readDuringAll(mutation: Mutation): World {
  const w = begin(mutation);
  const [, f, reader] = w.phones; // the reader has not seen `z`
  editAfterBackup(w);
  for (const name of ['a', 'b', 'c', 'd', 'e']) {
    w.edit(f, 'p0', name);
    w.sync(f, 'p0');
  }
  w.restore();
  w.setLink(true);
  until(w, 'all');
  for (let i = 0; i < 4; i++) w.deliver();
  w.sync(reader, 'p0');
  w.setLink(false);
  w.restore();
  w.sync(reader, 'p0');
  w.settle();
  return w;
}

/** A new key and an edit with it while `merge` is under way. */
function keyDuringMerge(mutation: Mutation): World {
  const w = begin(mutation);
  const [h, f] = w.phones;
  editAfterBackup(w);
  w.restore();
  w.edit(f, 'p0', 'a');
  w.sync(f, 'p0');
  w.setLink(true);
  until(w, 'merge');
  w.replaceKey('p0');
  w.edit(h, 'p0', 'b');
  w.sync(h, 'p0', { read: false });
  until(w, 'resume');
  w.deliver(); // applied, but the new device records come later by `push`
  w.sync(f, 'p0');
  w.settle();
  return w;
}

/**
 * A calendar is created while a rollback is being repaired, and a backup is
 * made then. Access taken away after that backup is restored must not return.
 */
function takenAfterSecondRestore(mutation: Mutation): World {
  const w = begin(mutation);
  editAfterBackup(w);
  w.restore();
  w.setLink(true);
  until(w, 'all');
  w.addCollection('p2');
  w.backup();
  w.calm();
  w.restore(1);
  w.switchAccess(w.phones[2], 'p2');
  w.settle();
  return w;
}

/** 180 days after an edit, a conflict with it is found. It is not cleared. */
function oldEventLosesToday(mutation: Mutation): World {
  const w = begin(mutation, true);
  const [h, f] = w.phones;
  editAfterBackup(w);
  w.setLink(true);
  w.calm();
  w.sync(f, 'p0');
  w.setLink(false);
  w.edit(h, 'p0', 'z');
  w.sync(h, 'p0', { read: false });
  const old = w.home.s.head!;
  w.clock += 1000;
  w.edit(f, 'p0', 'z');
  w.sync(f, 'p0', { read: false });
  w.setLink(true);
  for (let i = 0; i < 40 && !w.home.s.shared.has(old); i++) {
    // The Facade gets it, but nothing of the Facade reaches Home.
    w.link.queue = w.link.queue.filter((e) =>
      e.to === 'facade' || e.body.kind !== 'changes'
    );
    w.deliver();
  }
  w.setLink(false);
  w.jump(181);
  w.setLink(true);
  w.calm();
  w.clear(30);
  const id = w.home.s.paths.get('p0')!;
  if (w.home.choice(id, 'z').conflicts.length !== 1) {
    w.fail('8-too-early', 'cleared on the day it became a conflict');
  }
  w.settle();
  return w;
}

/**
 * An event that only Home has is hidden and cleared there. Its phone goes to the
 * Facade, which never had that name and cannot say that it is gone.
 */
function clearedUnshared(mutation: Mutation): World {
  const w = begin(mutation, true);
  const [h, f] = w.phones;
  h.at = 'facade';
  w.sync(h, 'p0');
  h.at = 'home';
  w.setLink(false);
  const write = (phone: typeof h, name: string) => {
    w.clock += 1000;
    w.edit(phone, 'p0', name, 'same');
    w.sync(phone, 'p0', { read: false });
  };
  write(f, 'two');
  write(h, 'one');
  f.at = 'home';
  write(f, 'two');
  w.clear(0);
  w.exchange();
  h.at = 'facade';
  w.settle();
  return w;
}

/** A copy of the last request of a full exchange arrives after a push. */
function resumeTwice(mutation: Mutation): World {
  const w = begin(mutation);
  w.setLink(false);
  w.replaceFacade();
  w.setLink(true);
  until(w, 'resume');
  const again = w.link.queue.find((e) => e.body.kind === 'resume')!;
  w.calm();
  w.edit(w.phones[0], 'p0', 'z');
  w.sync(w.phones[0], 'p0');
  w.calm();
  const n = w.link.fullExchanges;
  w.link.deliver(again);
  w.settle();
  if (w.link.fullExchanges > n) {
    w.fail('5-again', 'a full exchange that nothing asked for');
  }
  return w;
}

/** The phone holds the ETag of a cleared version that a restored Home lost. */
function oldEtagOfCleared(mutation: Mutation): World {
  const w = begin(mutation, true);
  const [h, f] = w.phones;
  w.setLink(false);
  w.edit(h, 'p0', 'z');
  w.sync(h, 'p0', { read: false });
  w.setLink(true);
  w.calm();
  w.sync(f, 'p0');
  w.setLink(false);
  w.edit(h, 'p0', 'z');
  w.sync(h, 'p0', { read: false }); // the loser, of a run that is lost
  w.clock += 1000;
  w.edit(f, 'p0', 'z');
  w.sync(f, 'p0', { read: false });
  w.setLink(true);
  w.calm();
  w.clear(0);
  w.calm();
  w.restore();
  w.calm();
  const id = w.home.s.paths.get('p0')!;
  const shown = w.home.view(id).visible.get('z')!.rev;
  w.clock += 1000;
  w.edit(h, 'p0', 'z');
  w.sync(h, 'p0', { read: false });
  if (w.home.view(id).visible.get('z')!.rev !== shown) {
    w.fail('8-old-etag', 'an edit of the cleared version is taken as new');
  }
  w.settle();
  return w;
}

/**
 * A row of edits that is longer than `replaces` can be loses. When all of it has
 * expired, a backup with only its beginning is put back.
 */
function longRowAndOldBackup(mutation: Mutation): World {
  const w = begin(mutation, true);
  const [h, f] = w.phones;
  const edit = (phone: typeof h, times: number) => {
    for (let i = 0; i < times; i++) {
      w.clock += 1000;
      w.edit(phone, 'p0', 'z');
      w.sync(phone, 'p0', { read: false });
    }
  };
  edit(f, 20);
  w.calm();
  w.backup();
  w.setLink(false);
  edit(f, 230);
  w.restore(0); // so the winner names nothing of the row
  edit(h, 1);
  w.setLink(true);
  w.calm();
  w.clear(0);
  w.calm();
  w.jump(181);
  w.calm();
  for (const role of ['home', 'facade'] as const) w.cleanUp(role);
  w.setLink(false);
  w.restore(1);
  w.setLink(true);
  w.calm();
  const id = w.home.s.paths.get('p0')!;
  if (w.home.choice(id, 'z').conflicts.length > 0) {
    w.fail('8-old-row', 'an older version of a cleared one is a conflict');
  }
  w.settle();
  return w;
}

/** By a Facade that somebody took over, at a position that is named already. */
function editUnseen(w: World, device: string, name: string): string {
  w.facade.skips = false;
  const id = w.home.s.paths.get('p0')!;
  const uid = w.facade.view(id).visible.get(name)!.uidTag;
  return w.facade.put(device, 'p0', name, { uid, body: 1 }, {}).rev!;
}

/**
 * A forged version of `y` names the next positions of its own Facade, and is
 * cleared. Half a year later the Facade gets there, and does not skip them:
 * nobody sees that edit, but it is in the history.
 */
function namedBeforeWritten(mutation: Mutation): World {
  const w = begin(mutation, true);
  const [h, f] = w.phones;
  for (const name of ['y', 'z']) {
    w.edit(h, 'p0', name);
    w.sync(h, 'p0');
  }
  w.calm();
  const { run, s } = w.facade;
  const next = Array.from({ length: 9 }, (_, i) => `${run}.${s.seq + 2 + i}`);
  w.facade.forge(f.device, 'p0', 'y', [], next);
  w.calm();
  w.clear(0);
  w.jump(181);
  w.calm();
  const id = w.home.s.paths.get('p0')!;
  const old = w.home.view(id).visible.get('z')!;
  const rev = editUnseen(w, f.device, 'z');
  w.calm();
  w.cleanUp('home');
  const left = w.home.revisions(id, 'z').map((r) => r.rev);
  for (const p of [old.rev, rev]) {
    if (!left.includes(p)) w.fail('10-named', `${p} is gone at once`);
  }
  return w; // not settled: the forged one took the event away from the phones
}

/** The last version under a name goes, long after the cleared one above it. */
function lastOfHidden(mutation: Mutation): World {
  const w = begin(mutation, true);
  const [h, f] = w.phones;
  w.setLink(false);
  const write = (phone: typeof h, name: string) => {
    w.clock += 1000;
    w.edit(phone, 'p0', name, 'same');
    w.sync(phone, 'p0', { read: false });
  };
  write(f, 'two');
  write(f, 'two');
  write(h, 'one');
  w.setLink(true);
  w.calm();
  for (const phone of w.phones) w.sync(phone, 'p0');
  w.clear(0);
  w.jump(181);
  w.calm();
  const lists = () => w.phones.map((p) => p.fullLists).join();
  const before = lists();
  for (const role of ['home', 'facade'] as const) w.cleanUp(role);
  for (const phone of w.phones) w.sync(phone, 'p0');
  if (lists() !== before) w.fail('8-token', 'a phone lists everything again');
  w.settle();
  return w;
}

/** Home cleans up a version that names its next positions, the Facade not yet. */
function cleanedByOne(mutation: Mutation): World {
  const w = begin(mutation, true);
  const [h, f] = w.phones;
  w.edit(h, 'p0', 'x');
  w.sync(h, 'p0');
  w.calm();
  const { run, s } = w.home;
  const next = Array.from({ length: 90 }, (_, i) => `${run}.${s.seq + 2 + i}`);
  w.facade.forge(f.device, 'p0', 'x', [], next);
  w.calm();
  w.sync(h, 'p0');
  w.erase(h, 'p0', 'x');
  w.sync(h, 'p0');
  w.calm();
  w.jump(181);
  w.calm();
  w.cleanUp('home');
  w.calm();
  w.edit(h, 'p0', 'new');
  w.sync(h, 'p0');
  w.settle();
  return w;
}

/** Two forged versions of the properties name each other and the good one, and half a year passes. */
function propsInCircle(mutation: Mutation): World {
  const w = begin(mutation, true);
  const f = w.phones[1];
  const id = w.home.s.paths.get('p0')!;
  const { rev } = w.home.view(id).props!;
  w.facade.access(f.device, 'p0');
  const { run, s } = w.facade;
  const [one, two] = [`${run}.${s.seq + 1}`, `${run}.${s.seq + 2}`];
  w.facade.skips = false;
  w.facade.forgeAny(id, 'props', [rev, two]);
  w.facade.forgeAny(id, 'props', [rev, one]);
  w.calm();
  w.settle();
  return w;
}

/** An unverified change of the properties, above a forged event that names the good ones since half a year. */
function propsUnderEvent(mutation: Mutation): World {
  const w = begin(mutation, true);
  const f = w.phones[1];
  f.at = 'facade';
  const id = w.home.s.paths.get('p0')!;
  const { rev } = w.home.view(id).props!;
  w.facade.access(f.device, 'p0');
  w.facade.forgeAny(id, 'item', [rev]);
  w.calm();
  w.setLink(false);
  w.setProps(f, 'p0', true);
  w.jump(181);
  w.cleanUp('facade');
  w.setLink(true);
  w.calm();
  w.settle();
  return w;
}

/** Fixed sequences for what random steps hardly ever hit. */
const FIXED: Readonly<Record<number, (mutation: Mutation) => World>> = {
  18: backupDuringImport,
  28: expiredDuplicate,
  31: readDuringAll,
  36: keyDuringMerge,
  39: takenAfterSecondRestore,
  56: clearedUnshared,
  57: oldEtagOfCleared,
  59: oldEventLosesToday,
  61: longRowAndOldBackup,
  67: resumeTwice,
  71: lastOfHidden,
  74: namedBeforeWritten,
  75: namedBeforeWritten,
  77: cleanedByOne,
  79: propsInCircle,
  80: propsUnderEvent,
};

for (const [key, rule] of Object.entries(RULES)) {
  const mutation: Mutation = Number(key);
  Deno.test(`mutation ${mutation} is detected: ${rule}`, () => {
    const fixed = FIXED[mutation];
    if (fixed) {
      const [found] = fixed(mutation).failures;
      if (!found) {
        const trace = fixed(mutation).trace!.join('\n');
        throw new Error(`mutation ${mutation} survived\n${trace}`);
      }
      if (fixed(0).failures.length > 0) throw new Error('fails without it');
      console.log(`fixed sequence, check ${found.code}: ${found.detail}`);
      return;
    }
    const first = FIRST[mutation] ?? 1;
    for (let seed = first; seed < first + LIMIT; seed++) {
      const clears = mutation >= 50;
      const steps = makeSteps(seed, 80, () => true, false, clears);
      const broken = simulate({ seed, mutation, clears }, steps).failures;
      if (broken.length === 0) continue;
      if (simulate({ seed, clears }, steps).failures.length > 0) continue;
      const { code } = broken[0];
      const small = shrink(
        steps,
        (x) =>
          failsWith({ seed, mutation, clears }, x, code) &&
          simulate({ seed, clears }, x).failures.length === 0,
      );
      const w = simulate({ seed, mutation, clears }, small, true);
      console.log(`seed ${seed}, check ${code}\n${w.trace!.join('\n')}`);
      return;
    }
    throw new Error(`mutation ${mutation} survived ${LIMIT} runs`);
  });
}

// Since `resume` is one transaction, nothing logged before `merged` is ever
// pushed after it. So this rule of 10.1 is a second safeguard only, and
// breaking it alone has no effect. If this test fails, that has changed.
Deno.test('mutation 38 has no effect: a decision that is not logged', () => {
  for (let seed = 1; seed <= 5_000; seed++) {
    const steps = makeSteps(seed, 200, () => true, true);
    const [found] = simulate({ seed, mutation: 38 }, steps).failures;
    if (found) throw new Error(`seed ${seed}: ${found.code} ${found.detail}`);
  }
});
