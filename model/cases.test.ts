// The 46 fixed cases of section 13 of version 1, one test each, and 47 to 73 for
// later changes: cleared conflicts (7.5), refused edits, 8.5. Each test states what
// the design promises, so a red test is a mistake in the design.

import type { Position, Revision } from './choose.ts';
import type { Role } from './node.ts';
import { type Phone, World } from './world.ts';

const P = 'p0';

function check(ok: boolean, what: string, w: World): void {
  if (!ok) throw new Error(`${what}\n${w.trace!.join('\n')}`);
}

function start(): World {
  const w = new World({ seed: 1, plain: true });
  w.trace = [];
  return w;
}

function tick(w: World): void {
  w.clock += 1000;
}

function at(w: World, index: number, role: Role): Phone {
  const phone = w.phones[index];
  phone.at = role;
  return phone;
}

/** The phone edits and sends, without a new listing. */
function put(w: World, phone: Phone, name: string, uid?: string): Position {
  tick(w);
  w.edit(phone, P, name, uid);
  w.sync(phone, P, { read: false });
  w.link.react();
  return phone.paths.get(P)!.items.get(name)?.etag ?? 'none';
}

function erase(w: World, phone: Phone, name: string): void {
  tick(w);
  w.erase(phone, P, name);
  w.sync(phone, P, { read: false });
  w.link.react();
}

function syncAll(w: World): void {
  w.calm();
  for (const phone of w.phones) w.sync(phone, P);
  w.calm();
}

function shown(w: World, role: Role, name: string): Revision | undefined {
  return w.node(role).view(w.home.s.paths.get(P)!).visible.get(name);
}

function conflicts(w: World, role: Role, name: string): Position[] {
  const id = w.home.s.paths.get(P)!;
  return w.node(role).choice(id, name).conflicts.map((r) => r.rev);
}

function bothShow(w: World, name: string, rev: Position | undefined): void {
  for (const role of ['home', 'facade'] as Role[]) {
    const r = shown(w, role, name)?.rev;
    check(r === rev, `${role} shows ${r} for ${name}, not ${rev}`, w);
  }
}

function settled(w: World): void {
  w.settle();
  const list = w.failures.map((f) => `${f.code}: ${f.detail}`).join('; ');
  check(w.failures.length === 0, list, w);
}

/** Phone 0 at Home and phone 1 at the Facade both have `x`; the link is off. */
function apart(): { w: World; h: Phone; f: Phone; x: Position } {
  const w = start();
  const h = at(w, 0, 'home');
  const x = put(w, h, 'x', 'ux');
  const f = at(w, 1, 'facade');
  syncAll(w);
  w.setLink(false);
  return { w, h, f, x };
}

Deno.test('1 Home wins a conflict and its current revision stays', () => {
  const { w, h, f } = apart();
  const theirs = put(w, f, 'x');
  const ours = put(w, h, 'x');
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', ours);
  check(conflicts(w, 'home', 'x').includes(theirs), 'loser not listed', w);
  settled(w);
});

Deno.test('2 edited twice on the Facade, deleted at Home meanwhile', () => {
  const { w, h, f } = apart();
  put(w, f, 'x');
  const last = put(w, f, 'x');
  erase(w, h, 'x');
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', last);
  settled(w);
});

Deno.test("3 edit at Home while the Facade's version is deleted there", () => {
  const { w, h, f } = apart();
  put(w, f, 'x');
  const ours = put(w, h, 'x');
  at(w, 1, 'home');
  erase(w, f, 'x');
  // 7.2: the deletion loses at once against an edit the phone has not seen.
  check(shown(w, 'home', 'x')?.rev === ours, 'the other edit is gone', w);
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', ours);
  settled(w);
});

Deno.test('4 Home restored, the Facade has several unprocessed edits', () => {
  const { w, h, f } = apart();
  w.setLink(true);
  w.calm();
  w.backup();
  put(w, h, 'y');
  w.calm();
  w.setLink(false);
  put(w, f, 'x');
  put(w, f, 'x');
  const last = put(w, f, 'x');
  w.restore();
  w.setLink(true);
  w.calm();
  check(w.link.fullExchanges > 1, 'the rollback was not noticed', w);
  bothShow(w, 'x', last);
  settled(w);
});

Deno.test('5 Home restored, deletion at the Facade against an edit', () => {
  const { w, h, f } = apart();
  const ours = put(w, h, 'x');
  w.backup();
  put(w, h, 'y');
  w.sync(h, P);
  erase(w, f, 'x');
  w.restore();
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', ours);
  settled(w);
});

Deno.test('6 Home restored from before a device was removed', () => {
  const w = start();
  w.calm();
  w.backup();
  w.removeDevice(w.phones[2]);
  w.link.react();
  w.calm();
  w.restore();
  w.link.react();
  w.calm();
  for (const node of [w.home, w.facade]) {
    check(node.access('d2', P) === 401, `d2 still works at ${node.role}`, w);
  }
  settled(w);
});

Deno.test('7 a delayed copy of an old first push', () => {
  const w = start();
  const h = at(w, 0, 'home');
  put(w, h, 'x');
  const old = w.link.queue.find((e) => e.body.kind === 'push')!;
  check(old !== undefined, 'no push was sent', w);
  w.calm();
  const last = put(w, h, 'x');
  w.calm();
  const processed = w.facade.s.processed;
  w.link.queue.push(old);
  w.calm();
  check(w.facade.s.processed === processed, 'the old copy had an effect', w);
  bothShow(w, 'x', last);
  settled(w);
});

Deno.test('8 the Facade is away for longer than deletions are kept', () => {
  const { w, h } = apart();
  erase(w, h, 'x');
  w.jump(200);
  w.cleanUp('home');
  w.cleanUp('facade');
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', undefined);
  settled(w);
});

Deno.test('9 an old ETag from before a restart of the other node', () => {
  const { w, f } = apart();
  const old = put(w, f, 'x');
  w.crash('facade');
  const last = put(w, f, 'x');
  w.setLink(true);
  w.calm();
  const reply = w.home.put('d2', P, 'x', { uid: 'ux', body: 0 }, {
    match: old,
  });
  check(reply.status === 412, `${reply.status} instead of 412`, w);
  bothShow(w, 'x', last);
  settled(w);
});

Deno.test('10 a push interrupted between two pages, then a crossing', () => {
  const { w, h } = apart();
  put(w, h, 'a');
  put(w, h, 'b');
  put(w, h, 'c');
  put(w, h, 'x');
  w.sync(h, P);
  w.setLink(true);
  while (!shown(w, 'facade', 'a')) w.deliver();
  w.setLink(false);
  check(!shown(w, 'facade', 'c'), 'the push was not split', w);
  at(w, 0, 'facade');
  const mine = put(w, h, 'x');
  check(shown(w, 'facade', 'x')?.rev === mine, 'crossing edit not shown', w);
  w.sync(h, P);
  check(h.paths.get(P)!.items.has('c'), 'the phone went back', w);
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', mine);
  check(conflicts(w, 'home', 'x').length === 0, 'needless conflict', w);
  settled(w);
});

Deno.test('11 Home restored and restarted several times', () => {
  const { w, h, f } = apart();
  w.setLink(true);
  w.calm();
  w.backup();
  put(w, h, 'y');
  w.calm();
  w.setLink(false);
  const theirs = put(w, f, 'x');
  w.restore();
  w.home.put('d2', P, 'z', { uid: 'uz', body: 0 }, {});
  w.crash('home');
  w.home.put('d2', P, 'q', { uid: 'uq', body: 0 }, {});
  w.restore();
  w.crash('home');
  const last = put(w, h, 's');
  w.crash('home');
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', theirs);
  bothShow(w, 's', last);
  settled(w);
});

Deno.test('12 one UID under two names, the link fails before that', () => {
  const { w, h, f } = apart();
  put(w, h, 'one', 'same');
  const later = put(w, f, 'two', 'same');
  w.setLink(true);
  w.deliver();
  w.deliver();
  w.deliver();
  w.setLink(false);
  w.setLink(true);
  w.calm();
  bothShow(w, 'two', later);
  bothShow(w, 'one', undefined);
  settled(w);
});

Deno.test('13 an entry that fails verification', () => {
  const { w, f, x } = apart();
  const id = w.home.s.paths.get(P)!;
  const props = w.home.view(id).props!.rev;
  tick(w);
  w.edit(f, P, 'x');
  w.sync(f, P, { read: false, invalid: true });
  w.setProps(f, P, true);
  w.setLink(true);
  w.calm();
  check(w.home.s.quarantine.size === 2, 'not in quarantine', w);
  bothShow(w, 'x', x);
  check(w.facade.view(id).props?.rev === props, 'the calendar is gone', w);
  settled(w);
});

Deno.test('14 edits with the old and the new key in any order', () => {
  for (const reversed of [false, true]) {
    const { w, h, f } = apart();
    const theirs = put(w, f, 'x');
    w.replaceKey(P);
    const ours = put(w, h, 'y');
    w.setLink(true);
    for (let i = 0; i < 40; i++) {
      w.deliver(reversed ? w.link.queue.length - 1 : 0);
    }
    w.calm();
    bothShow(w, 'x', theirs);
    bothShow(w, 'y', ours);
    const later = put(w, f, 'x');
    w.calm();
    bothShow(w, 'x', later);
    const keys = [theirs, ours, later].map((rev) =>
      [...w.home.s.held.values()].flatMap((names) => [...names.values()].flat())
        .find((r) => r.rev === rev)!.key
    );
    const [first, second] = w.home.s.roots.get(w.home.s.paths.get(P)!)!.seals;
    check(keys.join() === `${first},${second},${second}`, `keys ${keys}`, w);
    settled(w);
  }
});

Deno.test('15 two phones, one event, the Facade alone, one old copy', () => {
  const { w, f } = apart();
  const other = at(w, 2, 'facade');
  const first = put(w, f, 'x');
  put(w, other, 'x');
  check(shown(w, 'facade', 'x')?.rev === first, 'the old copy won', w);
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', first);
  settled(w);
});

Deno.test('16 the winner of a conflict is deleted', () => {
  const { w, h, f } = apart();
  put(w, f, 'x');
  put(w, h, 'x');
  w.setLink(true);
  w.calm();
  check(conflicts(w, 'home', 'x').length === 1, 'no conflict', w);
  erase(w, h, 'x');
  w.calm();
  bothShow(w, 'x', undefined);
  settled(w);
});

Deno.test('17 a visible item with a hidden duplicate is deleted', () => {
  const { w, h, f } = apart();
  put(w, f, 'two', 'same');
  put(w, h, 'one', 'same');
  w.setLink(true);
  w.calm();
  const id = w.home.s.paths.get(P)!;
  check(w.home.view(id).hidden.length === 1, 'nothing is hidden', w);
  erase(w, h, 'one');
  w.calm();
  bothShow(w, 'one', undefined);
  bothShow(w, 'two', undefined);
  settled(w);
});

Deno.test('18 a crossing deletion of a version lost with a Facade', () => {
  const { w, f } = apart();
  put(w, f, 'x');
  at(w, 1, 'home');
  erase(w, f, 'x');
  w.replaceFacade();
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', undefined);
  w.jump(181);
  w.cleanUp('home');
  w.cleanUp('facade');
  bothShow(w, 'x', undefined);
  settled(w);
});

Deno.test('19 Home restored twice from the same backup', () => {
  const { w, h } = apart();
  w.backup();
  w.setLink(true);
  const last = put(w, h, 'x');
  w.calm();
  for (let i = 0; i < 2; i++) {
    w.restore();
    w.setLink(false);
    w.setLink(true);
    w.calm();
    bothShow(w, 'x', last);
  }
  settled(w);
});

Deno.test('19b the same after an edit during the full exchange', () => {
  const { w, h } = apart();
  w.backup();
  w.setLink(true);
  put(w, h, 'x');
  w.calm();
  w.restore();
  w.setLink(false);
  w.setLink(true);
  while (w.link.phase !== 'all') w.deliver();
  const during = put(w, h, 'y');
  while (!shown(w, 'facade', 'y')) w.deliver();
  check(!w.link.quiet(), 'the exchange was over already', w);
  w.restore();
  w.setLink(false);
  w.setLink(true);
  w.calm();
  bothShow(w, 'y', during);
  settled(w);
});

Deno.test('20 a restored Home with an admin change to push', () => {
  const { w, f } = apart();
  w.setLink(true);
  w.calm();
  w.backup();
  const theirs = put(w, f, 'x');
  w.calm();
  w.setLink(false);
  w.restore();
  w.replaceKey(P);
  w.switchAccess(w.phones[2], 'p1');
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', theirs);
  const p1 = w.facade.s.devices.get('d2')!.access['p1'];
  check(p1 === undefined, 'the admin change is lost', w);
  settled(w);
});

Deno.test('21 a deletion on the other node, clean-up on one side only', () => {
  for (const cleaner of ['home', 'facade'] as Role[]) {
    const { w, h } = apart();
    put(w, h, 'y');
    w.sync(h, P);
    at(w, 0, 'facade');
    erase(w, h, 'y');
    w.setLink(true);
    const id = w.home.s.paths.get(P)!;
    while (shown(w, 'home', 'y')) {
      // Home learns of the deletion, but the Facade confirms nothing.
      w.link.queue = w.link.queue.filter((e) => e.body.kind !== 'push');
      w.deliver();
    }
    w.setLink(false);
    w.jump(181);
    w.cleanUp(cleaner);
    check(!w.home.view(id).visible.has('y'), 'y is back at Home', w);
    w.setLink(true);
    w.calm();
    bothShow(w, 'y', undefined);
    settled(w);
  }
});

Deno.test('22 a read on an idle link', () => {
  const { w, h } = apart();
  w.backup();
  const last = put(w, h, 'x');
  w.sync(h, P);
  w.setLink(true);
  w.calm();
  w.restore();
  w.setLink(false);
  w.setLink(true);
  w.calm();
  const { answers } = h;
  const { clock } = w;
  w.sync(h, P);
  w.calm();
  check(h.answers > answers && w.clock === clock, 'no answer', w);
  check(h.paths.get(P)!.items.get('x')?.etag === last, 'old state', w);
  settled(w);
});

Deno.test('22b an older reply is still on the way', () => {
  const { w, h } = apart();
  w.setLink(true);
  w.calm();
  put(w, h, 'x'); // its push says that this is `head`
  const last = put(w, h, 'x');
  w.sync(h, P);
  at(w, 0, 'facade');
  w.sync(h, P);
  check(h.wait !== null, 'the read does not wait', w);
  w.deliver(w.link.queue.findIndex((e) => e.body.kind === 'push'));
  check(h.paths.get(P)!.items.get('x')?.etag === last, 'went back', w);
  w.calm();
  check(h.wait === null, 'the read still waits', w);
  check(h.paths.get(P)!.items.get('x')?.etag === last, 'old state', w);
  settled(w);
});

Deno.test('23 a new calendar, then a phone crossing', () => {
  const { w, h } = apart();
  w.addCollection('p2');
  w.sync(h, 'p2');
  w.edit(h, 'p2', 'party');
  w.sync(h, 'p2');
  at(w, 0, 'facade');
  w.sync(h, 'p2');
  check(h.paths.get('p2')?.items.size === 1, 'the calendar is gone', w);
  w.setLink(true);
  w.sync(h, 'p2');
  check(h.wait !== null, 'the read does not wait', w);
  w.calm();
  check(h.paths.get('p2')?.items.size === 1, 'the calendar is gone', w);
  settled(w);
});

Deno.test('24 access changed on both sides of a restore', () => {
  const w = start();
  w.calm();
  w.backup();
  w.switchAccess(w.phones[1], 'p0');
  const lost = w.home.s.devices.get('d1')!.version;
  w.link.react();
  w.calm();
  w.restore();
  w.switchAccess(w.phones[1], 'p1');
  const again = w.home.s.devices.get('d1')!.version;
  check(lost === again, 'the versions are not equal', w);
  w.link.react();
  w.calm();
  for (const node of [w.home, w.facade]) {
    const { access, version } = node.s.devices.get('d1')!;
    check(Object.keys(access).length === 0, `${node.role} gives access`, w);
    check(version > lost, 'the version did not grow', w);
  }
  settled(w);
});

Deno.test('25 a phone drops an event that was lost with a node', () => {
  const { w, h, f } = apart();
  w.sync(f, P);
  put(w, f, 'a'); // no refresh after this
  at(w, 1, 'home');
  w.replaceFacade();
  w.setLink(true);
  w.calm();
  w.sync(f, P);
  w.calm();
  check(!f.paths.get(P)!.items.has('a'), 'phone1 keeps a', w);
  w.sync(h, P);
  w.setLink(false);
  w.backup();
  put(w, h, 'b'); // the Facade never gets it
  w.restore();
  w.setLink(true);
  w.calm();
  w.sync(h, P);
  w.calm();
  check(!h.paths.get(P)!.items.has('b'), 'phone0 keeps b', w);
  settled(w);
});

Deno.test('26 renamed on one node, then edited on the other', () => {
  const { w, h } = apart();
  tick(w);
  w.move(h, P, 'x', P, 'y');
  w.sync(h, P);
  at(w, 0, 'facade');
  const last = put(w, h, 'y');
  check(shown(w, 'facade', 'y')?.rev === last, 'the edit is not shown', w);
  check(!shown(w, 'facade', 'x'), 'the event is there twice', w);
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', undefined);
  bothShow(w, 'y', last);
  settled(w);
});

Deno.test('27 clean-up while the named version is still at the other node', () => {
  const { w, h } = apart();
  put(w, h, 'y');
  w.sync(h, P);
  at(w, 0, 'facade');
  erase(w, h, 'y');
  const gone = w.facade.s.head;
  w.setLink(true);
  for (let i = 0; i < 60 && w.facade.s.confirmed !== gone; i++) {
    // The Facade's log gets through, Home's does not.
    w.link.queue = w.link.queue.filter((e) => e.body.kind !== 'push');
    w.deliver();
  }
  check(w.facade.s.confirmed === gone, 'the deletion is not confirmed', w);
  w.setLink(false);
  w.jump(181);
  w.cleanUp('facade');
  w.setLink(true);
  w.calm();
  bothShow(w, 'y', undefined);
  settled(w);
});

Deno.test('28 a backup between a restore and the end of the exchange', () => {
  for (const phase of ['hello', 'all', 'merge', 'resume', 'normal']) {
    const { w, h } = apart();
    w.backup();
    w.setLink(true);
    const last = put(w, h, 'x');
    w.removeDevice(w.phones[2]);
    w.link.react();
    w.calm();
    w.restore();
    w.setLink(false);
    w.setLink(true);
    for (let i = 0; i < 60 && w.link.phase !== phase; i++) w.deliver();
    check(w.link.phase === phase, `never in ${phase}`, w);
    w.backup();
    w.calm();
    w.restore(1);
    w.setLink(false);
    w.setLink(true);
    w.calm();
    bothShow(w, 'x', last);
    check(!w.home.s.devices.has('d2'), 'd2 has access again', w);
    settled(w);
  }
});

Deno.test('29 history shortened, then an unverified edit is rejected', () => {
  for (const days of [0, 181]) {
    const { w, f, x } = apart();
    tick(w);
    w.edit(f, P, 'x');
    w.sync(f, P, { read: false, invalid: true });
    if (days > 0) w.jump(days);
    w.cleanUp('facade', days === 0);
    w.setLink(true);
    w.calm();
    bothShow(w, 'x', x);
    settled(w);
  }
});

Deno.test('30 a key replaced before and after a restore', () => {
  const { w, h, f } = apart();
  w.setLink(true);
  w.calm();
  w.backup();
  w.replaceKey(P);
  const old = put(w, h, 'x');
  w.calm();
  w.setLink(false);
  w.restore();
  w.replaceKey(P);
  const later = put(w, h, 'y');
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', old);
  bothShow(w, 'y', later);
  w.sync(f, P);
  w.calm();
  const last = put(w, f, 'x');
  w.calm();
  bothShow(w, 'x', last);
  const id = w.home.s.paths.get(P)!;
  for (const node of [w.home, w.facade]) {
    for (const r of node.view(id).visible.values()) {
      for (const d of ['d0', 'd1', 'd2']) {
        check(node.opens(d, r), `${d} cannot open ${r.rev}`, w);
      }
    }
  }
  settled(w);
});

Deno.test('31 a deletion names a lost version, the one before is unknown', () => {
  const { w, h } = apart();
  put(w, h, 'y');
  w.backup();
  put(w, h, 'y');
  w.sync(h, P);
  w.restore();
  at(w, 0, 'facade');
  erase(w, h, 'y');
  w.setLink(true);
  w.calm();
  bothShow(w, 'y', undefined);
  w.crash('home');
  w.jump(181);
  w.cleanUp('home');
  w.cleanUp('facade');
  w.calm();
  bothShow(w, 'y', undefined);
  settled(w);
});

Deno.test('32 access changed before, after and since a backup', () => {
  for (const when of ['before', 'after', 'since']) {
    for (const gives of [false, true]) {
      const { w, h } = apart();
      w.setLink(true);
      if (gives) w.switchAccess(w.phones[2], 'p1');
      w.link.react();
      w.calm();
      const change = () => {
        w.switchAccess(w.phones[2], 'p1');
        w.link.react();
      };
      if (when === 'before') {
        w.setLink(false);
        change();
      }
      w.backup();
      if (when === 'after') {
        change();
        w.calm();
      }
      w.setLink(true);
      put(w, h, 'x'); // lost with the restore, but the Facade has it
      if (when !== 'before') w.calm();
      w.setLink(false);
      w.restore();
      if (when === 'since') change();
      w.setLink(true);
      w.calm();
      for (const node of [w.home, w.facade]) {
        const has = 'p1' in node.s.devices.get('d2')!.access;
        if (!gives) check(!has, `taken ${when}: ${node.role} gives it`, w);
        else {
          const listed = w.grants.some((g) =>
            g.device === 'd2' && g.gives && g.listed
          );
          check(has || listed, `given ${when}: gone, not listed`, w);
        }
      }
      settled(w);
    }
  }
});

Deno.test('33 a full exchange interrupted after each step', () => {
  for (const fresh of [false, true]) {
    for (let steps = 0; steps < 14; steps++) {
      const { w, h } = apart();
      w.setLink(true);
      w.calm();
      w.backup();
      const last = put(w, h, 'x');
      w.calm();
      w.setLink(false);
      if (fresh) w.replaceFacade();
      else w.restore();
      w.setLink(true);
      for (let i = 0; i < steps; i++) w.deliver();
      w.setLink(false);
      w.switchAccess(w.phones[2], 'p1');
      w.addCollection('p2');
      w.setLink(true);
      w.calm();
      bothShow(w, 'x', last);
      for (const node of [w.home, w.facade]) {
        const taken = !('p1' in node.s.devices.get('d2')!.access);
        const given = 'p2' in node.s.devices.get('d0')!.access;
        const what = `${fresh ? 'new Facade' : 'restore'}, ${steps} messages`;
        check(taken, `${what}: ${node.role} gives p1 to d2`, w);
        check(given, `${what}: ${node.role} has no p2 for d0`, w);
      }
      settled(w);
    }
  }
});

Deno.test('34 a calendar removed and created again during an outage', () => {
  const { w, h } = apart();
  at(w, 1, 'home');
  w.removeCollection('p1');
  w.addCollection('p1');
  const path = [...w.home.s.paths.keys()].find((p) => p.startsWith('p1'))!;
  w.sync(h, path);
  w.edit(h, path, 'a');
  w.sync(h, path);
  at(w, 0, 'facade');
  w.edit(h, path, 'b');
  w.sync(h, path);
  w.setLink(true);
  w.calm();
  w.sync(h, path);
  w.calm();
  check(h.paths.get(path)?.items.has('a') ?? false, 'a is gone', w);
  settled(w);
});

Deno.test('35 a new key, the link fails between two records', () => {
  const { w, h, f } = apart();
  w.replaceKey(P);
  const id = w.home.s.paths.get(P)!;
  w.setLink(true);
  const has = (d: string) => w.facade.s.devices.get(d)!.seals[id].length === 2;
  for (let i = 0; i < 60 && !has('d0'); i++) w.deliver();
  w.setLink(false);
  check(has('d0') && !has('d2'), 'all records came at once', w);
  at(w, 0, 'facade');
  put(w, h, 'y');
  const other = at(w, 2, 'facade');
  w.sync(other, P, {});
  w.sync(f, P);
  check(w.failures.length === 0, 'a phone cannot open y', w);
  w.setLink(true);
  w.calm();
  put(w, h, 'z');
  w.calm();
  settled(w);
});

Deno.test('36 a lost run of which only a part reached the Facade', () => {
  for (const place of ['home', 'facade'] as Role[]) {
    const { w, h } = apart();
    w.setLink(true);
    w.calm();
    w.backup();
    put(w, h, 'x');
    w.calm();
    w.setLink(false);
    put(w, h, 'x'); // never leaves Home
    w.sync(h, P);
    w.restore();
    at(w, 0, place);
    erase(w, h, 'x');
    w.setLink(true);
    w.calm();
    bothShow(w, 'x', undefined);
    w.jump(181);
    w.cleanUp('home');
    w.cleanUp('facade');
    w.calm();
    bothShow(w, 'x', undefined);
    settled(w);
  }
});

Deno.test('37 many edits on top of a version that is lost for good', () => {
  const { w, h, f } = apart();
  put(w, h, 'x'); // phone1 never sees it
  put(w, f, 'x');
  w.replaceFacade();
  at(w, 1, 'home');
  w.setLink(true);
  w.calm();
  let last = '';
  for (let i = 0; i < 130; i++) last = put(w, f, 'x');
  w.calm();
  bothShow(w, 'x', last);
  check(conflicts(w, 'home', 'x').length === 0, 'conflicts stay', w);
  const id = w.home.s.paths.get(P)!;
  for (const node of [w.home, w.facade]) {
    const lists = node.revisions(id, 'x').map((r) => r.replaces.length);
    check(Math.max(...lists) <= 100, 'a list has more than 100 marks', w);
  }
  w.jump(181);
  w.cleanUp('home');
  w.cleanUp('facade');
  for (const node of [w.home, w.facade]) {
    const left = node.revisions(id, 'x').length;
    check(left === 1, `${node.role} keeps ${left} versions`, w);
  }
  bothShow(w, 'x', last);
  settled(w);
});

Deno.test('38 a phone away for more than 180 days', () => {
  for (const role of ['home', 'facade'] as Role[]) {
    const { w, h, f } = apart();
    w.setLink(true);
    w.calm();
    const away = at(w, 2, role);
    w.sync(away, P);
    w.calm();
    check(away.paths.get(P)!.items.has('x'), 'x never arrived', w);
    erase(w, role === 'home' ? h : f, 'x');
    w.calm();
    w.jump(181);
    w.cleanUp('home');
    w.cleanUp('facade');
    w.calm();
    w.sync(away, P);
    w.calm();
    check(!away.paths.get(P)!.items.has('x'), 'the phone keeps x', w);
    settled(w);
  }
});

Deno.test('39 more than 100 edits, some of them not yet shared', () => {
  for (const ends of ['edited', 'deleted']) {
    for (const messages of [0, 6, 20, 60]) {
      const { w, f } = apart();
      let last: string | undefined;
      for (let i = 0; i < 150; i++) last = put(w, f, 'x');
      w.setLink(true);
      for (let i = 0; i < messages; i++) w.deliver();
      w.setLink(false);
      w.cleanUp('facade', true);
      for (let i = 0; i < 10; i++) last = put(w, f, 'x');
      if (ends === 'deleted') {
        erase(w, f, 'x');
        last = undefined;
      }
      w.cleanUp('facade', true);
      w.setLink(true);
      w.calm();
      const what = `${ends}, ${messages} messages`;
      const show = () => {
        for (const role of ['home', 'facade'] as Role[]) {
          const r = shown(w, role, 'x')?.rev;
          check(r === last, `${what}: ${role} shows ${r}, not ${last}`, w);
          const n = conflicts(w, role, 'x').length;
          check(n === 0, `${what}: ${n} conflicts at ${role}`, w);
        }
      };
      show();
      for (const days of [100, 100]) {
        w.jump(days);
        w.cleanUp('home');
        w.cleanUp('facade');
        w.calm();
        show();
      }
      settled(w);
    }
  }
});

/** Delivers until the link is in this phase. */
function until(w: World, phase: string): void {
  for (let i = 0; i < 80 && w.link.phase !== phase; i++) w.deliver();
  check(w.link.phase === phase, `never in ${phase}`, w);
}

Deno.test('40 the exchange stops after part of merge, then a restore', () => {
  for (const fresh of [false, true]) {
    for (let steps = 0; steps < 10; steps++) {
      const { w, h } = apart();
      w.setLink(true);
      w.calm();
      w.backup();
      const last = put(w, h, 'x');
      w.calm();
      w.setLink(false);
      if (fresh) {
        w.replaceFacade();
        w.backup();
      } else w.restore();
      w.setLink(true);
      until(w, 'all');
      w.removeDevice(w.phones[2]);
      w.switchAccess(w.phones[1], 'p1');
      put(w, h, 'y');
      until(w, 'merge');
      for (let i = 0; i < steps; i++) w.deliver();
      w.setLink(false);
      const told = w.facade.s.removedDevices.has('d2');
      w.restore(fresh ? 1 : 0);
      w.setLink(true);
      w.calm();
      const what = `${fresh ? 'new Facade' : 'restore'}, ${steps} messages`;
      if (told) {
        check(!w.home.s.devices.has('d2'), `${what}: d2 is back`, w);
        const p1 = 'p1' in w.home.s.devices.get('d1')!.access;
        check(!p1, `${what}: d1 has p1 again`, w);
      }
      bothShow(w, 'x', last);
      settled(w);
    }
  }
});

Deno.test('41 the exchange stops while pages are put aside', () => {
  for (const then of ['nothing', 'crash', 'unpair', 'replace', 'restore']) {
    const { w, h, f, x } = apart();
    w.setLink(true);
    w.calm();
    w.backup();
    const last = put(w, h, 'x');
    w.addCollection('p2');
    w.link.react();
    w.calm();
    w.setLink(false);
    w.sync(f, P);
    put(w, f, 'x');
    w.restore();
    w.setLink(true);
    until(w, 'all');
    w.deliver();
    w.deliver();
    check(w.link.phase === 'all', 'all pages came at once', w);
    const same = shown(w, 'home', 'x')?.rev === x;
    check(same && !w.home.s.paths.has('p2'), 'a page is visible', w);
    w.setLink(false);
    if (then === 'crash') w.crash('home');
    if (then === 'restore') w.restore();
    if (then === 'unpair') w.unpair();
    if (then === 'replace') w.replaceFacade();
    check(shown(w, 'home', 'x')?.rev === x, 'Home has changed', w);
    w.setLink(true);
    w.calm();
    if (then === 'nothing' || then === 'crash' || then === 'restore') {
      check(shown(w, 'home', 'x')?.rev !== last, 'the edit is missing', w);
      check(w.home.s.paths.has('p2'), 'p2 is missing', w);
    }
    settled(w);
  }
});

Deno.test('42 an unverified edit in a full exchange', () => {
  const { w, h, f } = apart();
  const id = w.home.s.paths.get(P)!;
  const props = w.home.view(id).props!.rev;
  w.setLink(true);
  w.calm();
  w.backup();
  const last = put(w, h, 'x');
  w.calm();
  w.setLink(false);
  w.sync(f, P);
  tick(w);
  w.edit(f, P, 'x');
  w.sync(f, P, { read: false, invalid: true });
  w.setProps(f, P, true);
  w.restore();
  w.setLink(true);
  w.calm();
  check(w.link.fullExchanges > 1, 'the rollback was not noticed', w);
  bothShow(w, 'x', last);
  check(w.facade.view(id).props?.rev === props, 'the calendar is gone', w);
  settled(w);
});

Deno.test('42b an unverified edit between confirmation and rejection', () => {
  const { w, f } = apart();
  const good = put(w, f, 'x');
  w.sync(f, P);
  tick(w);
  w.edit(f, P, 'x');
  w.sync(f, P, { read: false, invalid: true });
  const bad = w.facade.s.head;
  w.setLink(true);
  for (let i = 0; i < 60 && w.facade.s.confirmed !== bad; i++) {
    w.link.queue = w.link.queue.filter((e) => e.body.kind !== 'push');
    w.deliver();
  }
  check(w.facade.s.confirmed === bad, 'never confirmed', w);
  w.cleanUp('facade', true);
  w.setLink(false);
  w.jump(181);
  w.cleanUp('facade');
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', good);
  settled(w);
});

Deno.test('43 saved at Home, Home restored, refreshed at the Facade', () => {
  const { w, f } = apart();
  w.setLink(true);
  w.calm();
  w.sync(f, P);
  w.calm();
  w.setLink(false);
  w.backup();
  at(w, 1, 'home');
  put(w, f, 'b');
  w.restore();
  at(w, 1, 'facade');
  w.setLink(true);
  w.calm();
  w.sync(f, P);
  w.calm();
  check(!f.paths.get(P)!.items.has('b'), 'the phone keeps b', w);
  settled(w);
});

Deno.test('44 both nodes restart in turn many times', () => {
  const { w } = apart();
  w.setLink(true);
  syncAll(w);
  const lists = () => Math.max(...w.phones.map((p) => p.fullLists));
  const before = lists();
  const restarts = 40;
  for (let i = 0; i < restarts; i++) {
    w.crash(i % 2 ? 'home' : 'facade');
    w.link.react();
    syncAll(w);
    syncAll(w);
  }
  const after = lists();
  check(after - before <= 2 * restarts, `${after - before} full lists`, w);
  for (let i = 0; i < 20; i++) {
    w.setLink(false);
    w.setLink(true);
    syncAll(w);
  }
  check(lists() === after, 'full lists without a restart', w);
  settled(w);
});

Deno.test('45 merge stops after each page, then Home is restored', () => {
  for (const again of [0, 1]) {
    for (let pages = 0; pages < 6; pages++) {
      const { w, h, f } = apart();
      w.setLink(true);
      w.calm();
      w.backup(); // 0: has `x`
      const last = put(w, h, 'x');
      erase(w, h, 'x');
      w.calm();
      w.backup(); // 1: has the deletion too
      for (const name of ['a', 'b', 'c', 'd']) put(w, h, name);
      w.calm();
      syncAll(w);
      w.jump(181);
      w.cleanUp('facade');
      w.calm();
      w.setLink(false);
      w.restore(1);
      w.setLink(true);
      until(w, 'merge');
      for (let i = 0; i < 2 * pages && w.link.phase === 'merge'; i++) {
        w.deliver();
        w.sync(f, P);
        check(!f.paths.get(P)!.items.has('x'), `x after ${i} messages`, w);
      }
      w.setLink(false);
      w.sync(f, P);
      w.restore(again);
      at(w, 1, 'home');
      w.sync(f, P);
      w.setLink(true);
      w.calm();
      if (again === 1) bothShow(w, 'x', undefined);
      check(shown(w, 'home', 'x')?.rev !== last, 'an older x is back', w);
      settled(w);
    }
  }
});

Deno.test('46 the answer to resume is lost', () => {
  for (const then of ['nothing', 'crash', 'facade', 'middle', 'old']) {
    for (const edits of [false, true]) {
      const { w, h, f } = apart();
      w.setLink(true);
      w.calm();
      w.backup(); // 0: before the lost edit
      const last = put(w, h, 'x');
      w.calm();
      w.setLink(false);
      const theirs = put(w, f, 'y');
      w.restore(0);
      w.setLink(true);
      until(w, 'resume');
      w.backup(); // 1: after `merged`, before the answer
      w.deliver();
      const { processed } = w.facade.s;
      check(w.home.contains(processed), 'resume was not applied', w);
      w.link.queue = []; // the answer is lost
      w.setLink(false);
      const n = w.link.fullExchanges;
      if (edits) {
        put(w, f, 'z');
        put(w, h, 'v');
      }
      if (then === 'crash') w.crash('home');
      if (then === 'facade') w.crash('facade');
      if (then === 'middle') w.restore(1);
      if (then === 'old') w.restore(0);
      w.setLink(true);
      w.calm();
      const more = w.link.fullExchanges - n;
      check(more === (then === 'old' ? 1 : 0), `${then}: ${more} more`, w);
      bothShow(w, 'x', last);
      bothShow(w, 'y', theirs);
      w.setLink(false);
      w.setLink(true);
      w.calm();
      check(w.link.fullExchanges === n + more, 'one more each time', w);
      settled(w);
    }
  }
});

// --- Cleared conflicts and refused edits ------------------------------------

/** As `apart`, with clearing and refused edits. */
function apartClearing(): { w: World; h: Phone; f: Phone; x: Position } {
  const w = new World({ seed: 1, plain: true, clears: true });
  w.trace = [];
  const h = at(w, 0, 'home');
  const x = put(w, h, 'x', 'ux');
  const f = at(w, 1, 'facade');
  syncAll(w);
  w.setLink(false);
  return { w, h, f, x };
}

/** What the nodes still hold of one name. */
function heldRevs(w: World, role: Role, name: string): Position[] {
  const id = w.home.s.paths.get(P)!;
  return w.node(role).revisions(id, name).map((r) => r.rev);
}

/** It is deleted, and nothing that it had replaced is a conflict now. */
function isGone(w: World, name: string, rev: Position): void {
  for (const role of ['home', 'facade'] as Role[]) {
    const held = heldRevs(w, role, name).includes(rev);
    check(!held, `${role} still holds ${rev}`, w);
    const n = conflicts(w, role, name).length;
    check(n === 0, `${role} has ${n} conflicts`, w);
  }
}

/** Both nodes have these in the history of that name. */
function keeps(w: World, name: string, ...revs: Position[]): void {
  for (const role of ['home', 'facade'] as Role[]) {
    const held = heldRevs(w, role, name);
    const { candidates } = w.node(role).choice(w.home.s.paths.get(P)!, name);
    for (const rev of revs) {
      check(held.includes(rev), `${role} has lost ${rev}`, w);
      const shows = candidates.some((r) => r.rev === rev);
      check(!shows, `${rev} is not history at ${role}`, w);
    }
  }
}

/** A conflict on `x`: two edits in a row lose against one later edit. */
function conflict(loser: Role): {
  w: World;
  h: Phone;
  f: Phone;
  lost: Position[];
  winner: Position;
} {
  const { w, h, f } = apartClearing();
  const [a, b] = loser === 'home' ? [h, f] : [f, h];
  const lost = [put(w, a, 'x'), put(w, a, 'x')];
  const winner = put(w, b, 'x');
  return { w, h, f, lost, winner };
}

Deno.test('47 a conflict is cleared after its days, on both nodes', () => {
  for (const loser of ['home', 'facade'] as Role[]) {
    const { w, lost, winner } = conflict(loser);
    w.setLink(true);
    syncAll(w);
    const id = w.home.s.paths.get(P)!;
    const tokens = () =>
      [w.home, w.facade].map((n) => JSON.stringify(n.token(id))).join();
    const before = tokens();
    w.jump(29);
    w.clear(30);
    w.calm();
    check(conflicts(w, 'facade', 'x').length === 1, 'too early', w);
    w.jump(1);
    w.clear(30);
    w.calm();
    bothShow(w, 'x', winner);
    isGone(w, 'x', lost.at(-1)!);
    keeps(w, 'x', lost[0]);
    check(tokens() === before, 'a sync token has changed', w);
    const lists = w.phones.map((p) => p.fullLists).join();
    syncAll(w);
    check(lists === w.phones.map((p) => p.fullLists).join(), 'full list', w);
    settled(w);
  }
});

Deno.test('48 Home without a Facade, then a new one', () => {
  const { w, lost, winner } = conflict('facade');
  w.setLink(true);
  w.calm();
  w.unpair();
  w.clear(0);
  check(shown(w, 'home', 'x')?.rev === winner, 'another version', w);
  check(!heldRevs(w, 'home', 'x').includes(lost[1]), 'Home still has it', w);
  w.phones[1].at = 'home';
  w.replaceFacade();
  w.setLink(true);
  w.calm();
  isGone(w, 'x', lost.at(-1)!);
  settled(w);
});

Deno.test('49 cleared during an outage', () => {
  const { w, h, lost, winner } = conflict('facade');
  w.setLink(true);
  while (conflicts(w, 'home', 'x').length === 0) {
    w.link.queue = w.link.queue.filter((e) => e.body.kind !== 'push');
    w.deliver();
  }
  w.setLink(false);
  w.jump(31);
  w.clear(30);
  check(conflicts(w, 'home', 'x').length === 0, 'still a conflict', w);
  check(shown(w, 'facade', 'x')?.rev === lost[1], 'not shown there', w);
  const later = put(w, h, 'x');
  w.setLink(true);
  w.calm();
  check(winner !== later, 'no later edit', w);
  bothShow(w, 'x', later);
  isGone(w, 'x', lost.at(-1)!);
  settled(w);
});

Deno.test('50 a version of Home that the Facade does not have yet stays', () => {
  const { w, h, x } = apartClearing();
  // The Facade's edit reaches Home, Home's own does not reach the Facade.
  const old = put(w, h, 'x');
  const f = w.phones[1];
  const winner = put(w, f, 'x');
  w.setLink(true);
  while (shown(w, 'home', 'x')?.rev !== winner) {
    w.link.queue = w.link.queue.filter((e) => e.body.kind !== 'push');
    w.deliver();
  }
  w.setLink(false);
  w.jump(31);
  w.clear(30);
  check(conflicts(w, 'home', 'x').join() === old, 'cleared too early', w);
  w.setLink(true);
  w.calm();
  w.clear(30);
  w.calm();
  check(x !== winner, 'no conflict', w);
  bothShow(w, 'x', winner);
  isGone(w, 'x', old);
  settled(w);
});

Deno.test('51 the same UID under two names', () => {
  const { w, h, f } = apartClearing();
  const lost = put(w, f, 'two', 'same');
  const winner = put(w, h, 'one', 'same');
  w.setLink(true);
  syncAll(w);
  w.clear(0);
  w.calm();
  isGone(w, 'two', lost);
  bothShow(w, 'one', winner);
  bothShow(w, 'two', undefined);
  syncAll(w);
  settled(w);
});

Deno.test('52 a hidden version whose name has another conflict waits', () => {
  const { w, h, f } = apartClearing();
  const other = put(w, f, 'a', 'other'); // loses the name `a`
  put(w, h, 'a', 'same'); // hidden behind `b`
  const [, , third] = w.phones;
  third.at = 'facade';
  const winner = put(w, third, 'b', 'same');
  w.setLink(true);
  w.calm();
  w.jump(31);
  // Only the hidden one is old enough.
  const { losing } = w.home.s;
  losing.set(other, w.clock);
  w.clear(30);
  bothShow(w, 'b', winner);
  bothShow(w, 'a', undefined);
  check(conflicts(w, 'home', 'a').join() === other, 'wrong order', w);
  w.jump(31);
  w.clear(30);
  w.calm();
  bothShow(w, 'a', undefined);
  isGone(w, 'a', other);
  settled(w);
});

Deno.test('53 an edit of the cleared version is on its way', () => {
  for (const later of [true, false]) {
    const { w, h, f, lost, winner } = conflict('facade');
    w.setLink(true);
    while (conflicts(w, 'home', 'x').length === 0) {
      w.link.queue = w.link.queue.filter((e) => e.body.kind !== 'push');
      w.deliver();
    }
    w.setLink(false);
    const edit = put(w, f, 'x'); // at the Facade, which still shows the loser
    w.clear(0);
    const last = later ? edit : put(w, h, 'x');
    w.setLink(true);
    w.calm();
    bothShow(w, 'x', last);
    const list = conflicts(w, 'home', 'x').join();
    check(list === (later ? winner : edit), `conflicts: ${list}`, w);
    // The first one is history of the new edit now, so the Facade may have it.
    for (const role of ['home', 'facade'] as Role[]) {
      const has = heldRevs(w, role, 'x').includes(lost[1]);
      check(!has, `${role} still holds ${lost[1]}`, w);
    }
    settled(w);
  }
});

Deno.test('54 a phone still has the ETag of the cleared version', () => {
  for (const role of ['home', 'facade'] as Role[]) {
    const { w, f, lost, winner } = conflict('facade');
    w.setLink(true);
    w.calm();
    w.clear(0);
    w.calm();
    f.at = role;
    check(put(w, f, 'x') === lost[1], 'the edit was accepted', w);
    w.calm();
    bothShow(w, 'x', winner);
    check(conflicts(w, role, 'x').length === 0, 'a new conflict', w);
    settled(w);
  }
});

Deno.test('55 Home restored from before the clearing', () => {
  for (const then of ['nothing', 'deleted', 'edited']) {
    for (const has of ['both', 'loser', 'neither']) {
      const { w, h, f } = apartClearing();
      if (has === 'neither') w.backup();
      const first = put(w, h, 'x');
      if (has === 'loser') w.backup();
      const lost = put(w, h, 'x');
      const winner = put(w, f, 'x');
      w.setLink(true);
      syncAll(w);
      if (has === 'both') w.backup();
      w.clear(0);
      w.calm();
      let last: Position | undefined = winner;
      if (then === 'deleted') {
        erase(w, h, 'x');
        last = undefined;
      } else if (then === 'edited') last = put(w, h, 'x');
      w.calm();
      w.setLink(false);
      w.restore();
      w.setLink(true);
      w.calm();
      bothShow(w, 'x', last);
      isGone(w, 'x', lost);
      keeps(w, 'x', first);
      settled(w);
    }
  }
});

Deno.test('56 restored, and the clearing had not reached the Facade', () => {
  const { w, lost, winner } = conflict('facade');
  w.setLink(true);
  syncAll(w);
  w.backup();
  w.setLink(false);
  w.clear(0);
  w.restore();
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', winner);
  for (const role of ['home', 'facade'] as Role[]) {
    check(conflicts(w, role, 'x').join() === lost[1], 'not a conflict', w);
  }
  w.clear(0);
  w.calm();
  isGone(w, 'x', lost.at(-1)!);
  settled(w);
});

Deno.test('57 a full exchange that stops at each step, with a clearing', () => {
  for (const fresh of [false, true]) {
    for (const when of ['before', 'during']) {
      for (let steps = 0; steps < 16; steps++) {
        const { w, h, lost, winner } = conflict('facade');
        w.backup();
        w.setLink(true);
        syncAll(w);
        put(w, h, 'y');
        w.calm();
        if (when === 'before') w.clear(0);
        w.setLink(false);
        if (fresh) w.replaceFacade();
        else w.restore();
        w.setLink(true);
        for (let i = 0; i < steps; i++) w.deliver();
        if (when === 'during') w.clear(0);
        w.setLink(false);
        w.setLink(true);
        w.calm();
        w.clear(0);
        w.calm();
        bothShow(w, 'x', winner);
        isGone(w, 'x', lost.at(-1)!);
        settled(w);
      }
    }
  }
});

Deno.test('58 more than 100 edits in a row lose and are cleared', () => {
  for (const loser of ['home', 'facade'] as Role[]) {
    const { w, h, f } = apartClearing();
    const [a, b] = loser === 'home' ? [h, f] : [f, h];
    const lost: Position[] = [];
    for (let i = 0; i < 230; i++) lost.push(put(w, a, 'x'));
    const winner = put(w, b, 'x');
    w.setLink(true);
    w.calm();
    w.clear(0);
    w.calm();
    bothShow(w, 'x', winner);
    isGone(w, 'x', lost.at(-1)!);
    for (const days of [100, 100]) {
      w.jump(days);
      w.cleanUp('home');
      w.cleanUp('facade');
      w.calm();
      bothShow(w, 'x', winner);
      isGone(w, 'x', lost.at(-1)!);
    }
    for (const role of ['home', 'facade'] as Role[]) {
      const left = heldRevs(w, role, 'x').filter((r) => lost.includes(r));
      check(left.length === 0, `${role} still holds ${left}`, w);
    }
    settled(w);
  }
});

Deno.test('59 a cleared version under an edit that is rejected', () => {
  const { w, f, lost, winner } = conflict('facade');
  w.setLink(true);
  while (conflicts(w, 'home', 'x').length === 0) {
    w.link.queue = w.link.queue.filter((e) => e.body.kind !== 'push');
    w.deliver();
  }
  w.setLink(false);
  w.clear(0);
  tick(w);
  w.edit(f, P, 'x');
  w.sync(f, P, { read: false, invalid: true });
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', winner);
  isGone(w, 'x', lost.at(-1)!);
  settled(w);
});

Deno.test('60 refused edits change nothing and reach Home', () => {
  const { w, h, f, x } = apartClearing();
  const third = at(w, 2, 'facade');
  const shownNow = put(w, f, 'x');
  const id = w.home.s.paths.get(P)!;
  const token = JSON.stringify(w.facade.token(id));
  for (let i = 0; i < 3; i++) put(w, third, 'x'); // with the ETag of `x`
  check(w.facade.s.refusedEdits.size === 3, 'not kept', w);
  check(JSON.stringify(w.facade.token(id)) === token, 'token changed', w);
  check(shown(w, 'facade', 'x')?.rev === shownNow, 'another version', w);
  w.setLink(true);
  w.calm();
  check(x !== shownNow && h.at === 'home', 'no edit', w);
  bothShow(w, 'x', shownNow);
  check(w.home.s.refusedEdits.size === 3, 'not at Home', w);
  check(w.facade.s.refusedEdits.size === 0, 'still at the Facade', w);
  check(conflicts(w, 'home', 'x').length === 0, 'a conflict', w);
  w.clear(0);
  check(w.home.s.refusedEdits.size === 0, 'not cleared', w);
  settled(w);
});

Deno.test('61 false marks in a full exchange without a rollback', () => {
  const { w, h, lost, winner } = conflict('facade');
  w.setLink(true);
  syncAll(w);
  const other = put(w, h, 'y');
  w.clear(0);
  w.calm();
  const n = w.link.fullExchanges;
  w.exchange();
  w.calm();
  check(w.link.fullExchanges === n + 1, 'no full exchange', w);
  const sent = w.counts.get('false mark sent') ?? 0;
  const ignored = w.counts.get('false mark ignored and reported') ?? 0;
  check(sent > 0 && ignored === sent, `${ignored} of ${sent} ignored`, w);
  check(w.counts.has('true mark sent with a false list'), 'none known', w);
  bothShow(w, 'x', winner);
  bothShow(w, 'y', other);
  isGone(w, 'x', lost.at(-1)!);
  settled(w);
});

Deno.test('62 a `resume` request arrives twice, the second after a push', () => {
  const { w, h } = apart();
  w.replaceFacade();
  w.setLink(true);
  until(w, 'resume');
  const again = w.link.queue.find((e) => e.body.kind === 'resume')!;
  w.calm();
  const last = put(w, h, 'x');
  w.calm();
  const { processed } = w.facade.s;
  const n = w.link.fullExchanges;
  w.link.queue.push(again);
  w.calm();
  check(w.facade.s.processed === processed, 'the Facade went back', w);
  w.setLink(false);
  w.setLink(true);
  w.calm();
  check(w.link.fullExchanges === n, 'a needless full exchange', w);
  bothShow(w, 'x', last);
  settled(w);
});

Deno.test('63 a new Facade, then a phone crossing with the link down', () => {
  const { w, h, f } = apart();
  put(w, f, 'x');
  w.setLink(true);
  w.calm();
  w.replaceFacade();
  w.calm();
  w.sync(h, P);
  w.setLink(false);
  at(w, 0, 'facade');
  const { answers } = h;
  w.sync(h, P);
  check(h.answers === answers + 1, 'the Facade answers 503', w);
  settled(w);
});

// --- What a cleared version had replaced stays in the history (7.4, row 3) --

/** Clean-up on both nodes, with what it asks for. */
function cleanBoth(w: World): void {
  for (const role of ['home', 'facade'] as Role[]) w.cleanUp(role);
  w.calm();
}

/** Nothing of these is left at either node. */
function nowhere(w: World, name: string, ...revs: Position[]): void {
  for (const role of ['home', 'facade'] as Role[]) {
    const left = heldRevs(w, role, name).filter((r) => revs.includes(r));
    check(left.length === 0, `${role} still holds ${left}`, w);
  }
}

const GOOD = ['b', 'c', 'd', 'e'];

/**
 * Somebody who took over the Facade forges a version of `a` over four good
 * events, and it loses.
 */
function attack() {
  const w = new World({ seed: 1, plain: true, clears: true });
  w.trace = [];
  const h = at(w, 0, 'home');
  const f = at(w, 1, 'facade');
  for (const name of ['a', ...GOOD]) put(w, h, name);
  syncAll(w);
  const revs = GOOD.map((name) => shown(w, 'home', name)!.rev);
  w.forge(f, P, 0);
  syncAll(w);
  for (const name of GOOD) bothShow(w, name, undefined); // only in the history
  const [forged] = conflicts(w, 'home', 'a');
  check(forged !== undefined, 'no conflict', w);
  return {
    w,
    forged,
    keepsAll: () => GOOD.forEach((name, i) => keeps(w, name, revs[i])),
    allGone: () => GOOD.forEach((name, i) => nowhere(w, name, revs[i])),
  };
}

Deno.test('64 a forged version over good ones does not shorten the history', () => {
  const { w, forged, keepsAll, allGone } = attack();
  const id = w.home.s.paths.get(P)!;
  w.jump(1);
  w.clear(1);
  w.calm();
  isGone(w, 'a', forged);
  for (const days of [0, 100, 78]) { // 179 in all
    w.jump(days);
    cleanBoth(w);
    keepsAll();
  }
  // The history page can restore one.
  const [old] = w.home.revisions(id, 'c');
  const now = w.home.restoreRevision(old, 'other');
  w.calm();
  bothShow(w, 'c', now);
  w.jump(1);
  cleanBoth(w);
  allGone();
  bothShow(w, 'c', now);
  settled(w);
});

Deno.test('65 Home is restored to before or after it cleared a version', () => {
  for (const when of ['before', 'after']) {
    const { w, forged, keepsAll, allGone } = attack();
    w.jump(1);
    if (when === 'before') w.backup();
    w.clear(1);
    w.calm();
    if (when === 'after') w.backup();
    w.jump(170);
    w.setLink(false);
    w.restore();
    w.setLink(true);
    w.calm();
    cleanBoth(w);
    isGone(w, 'a', forged);
    keepsAll();
    // The restored Home still knows that it has had the forged one since then.
    w.jump(10);
    cleanBoth(w);
    allGone();
    settled(w);
  }
});

Deno.test('66 two cleared versions had replaced the same: the first counts', () => {
  const { w, h, f, x } = apartClearing();
  const y = put(w, h, 'y');
  const first = put(w, f, 'x');
  put(w, h, 'x');
  w.setLink(true);
  syncAll(w);
  w.clear(0);
  w.jump(50);
  syncAll(w);
  w.forge(f, P, 1); // of `y`, over `x` and what that had replaced
  syncAll(w);
  const [second] = conflicts(w, 'home', 'y');
  w.clear(0);
  w.calm();
  isGone(w, 'x', first);
  keeps(w, 'x', x);
  isGone(w, 'y', second);
  bothShow(w, 'y', y);
  w.jump(129);
  cleanBoth(w);
  keeps(w, 'x', x);
  w.jump(1);
  cleanBoth(w);
  nowhere(w, 'x', x);
  settled(w);
});

Deno.test('67 a new Facade gets this history too', () => {
  const { w, forged, keepsAll, allGone } = attack();
  w.jump(1);
  w.clear(1);
  w.calm();
  w.jump(100);
  w.replaceFacade(); // everything is shared again from today
  w.calm();
  isGone(w, 'a', forged);
  for (const days of [0, 100, 79]) {
    w.jump(days);
    w.calm();
    cleanBoth(w);
    keepsAll();
  }
  w.jump(1);
  w.calm();
  cleanBoth(w);
  allGone();
  settled(w);
});

Deno.test('68 no full list when the last one of a name goes', () => {
  const { w, h, f } = apartClearing();
  const lost = [put(w, f, 'two', 'same'), put(w, f, 'two')];
  const winner = put(w, h, 'one', 'same');
  w.setLink(true);
  syncAll(w);
  w.clear(0);
  w.calm();
  isGone(w, 'two', lost[1]);
  keeps(w, 'two', lost[0]);
  const lists = () => w.phones.map((p) => p.fullLists).join();
  const before = lists();
  w.jump(181);
  w.calm();
  cleanBoth(w);
  nowhere(w, 'two', ...lost);
  syncAll(w);
  check(lists() === before, 'a full list', w);
  bothShow(w, 'one', winner);
  settled(w);
});

Deno.test('69 an old backup, after what was replaced has gone', () => {
  const { w, h, f } = apartClearing();
  w.setLink(true);
  w.calm();
  w.backup(); // 0: nothing of `z`
  for (let i = 0; i < 20; i++) put(w, f, 'z');
  w.calm();
  w.backup(); // 1: the beginning of the row
  w.setLink(false);
  let lost = '';
  for (let i = 0; i < 230; i++) lost = put(w, f, 'z');
  w.restore(0);
  const winner = put(w, h, 'z'); // it names nothing of the row
  w.setLink(true);
  w.calm();
  check(conflicts(w, 'home', 'z').join() === lost, 'no conflict', w);
  w.clear(0);
  w.calm();
  w.jump(181);
  w.calm();
  cleanBoth(w);
  w.setLink(false);
  w.restore(1);
  w.setLink(true);
  w.calm();
  bothShow(w, 'z', winner);
  isGone(w, 'z', lost);
  settled(w);
});

Deno.test('70 a Facade without space shortens this history too', () => {
  const { w, keepsAll } = attack();
  const id = w.home.s.paths.get(P)!;
  w.jump(1);
  w.clear(1);
  w.calm();
  w.cleanUp('facade', true);
  check(w.facade.revisions(id, 'c').length === 0, 'still at the Facade', w);
  check(w.home.revisions(id, 'c').length === 1, 'not at Home', w);
  w.exchange(); // Home sends them again
  w.calm();
  keepsAll();
  settled(w);
});

Deno.test('71 an old deletion under an event that was replaced just now', () => {
  const { w, h, f, x } = apartClearing();
  // A deletion that loses at once is no conflict, and nobody sees it.
  const now = put(w, h, 'x');
  erase(w, f, 'x');
  put(w, h, 'y');
  w.setLink(true);
  syncAll(w);
  bothShow(w, 'x', now);
  w.jump(181);
  w.calm();
  cleanBoth(w);
  nowhere(w, 'x', x);
  w.forge(f, P, 1); // of `y`, over `x`: now the deletion is what `x` shows
  syncAll(w);
  for (const days of [1, 100, 78]) {
    w.jump(days);
    w.calm();
    w.clear(1);
    w.calm();
    cleanBoth(w);
    keeps(w, 'x', now);
  }
  w.jump(1);
  w.calm();
  cleanBoth(w);
  nowhere(w, 'x', now);
  settled(w);
});

Deno.test('72 an edit at a position that a forged version had named', () => {
  const { w, h, f } = apartClearing();
  w.setLink(true);
  const old = put(w, h, 'y');
  syncAll(w);
  // Its own next positions: a Facade that was taken over need not skip them.
  const { run, s } = w.facade;
  const next = Array.from({ length: 9 }, (_, i) => `${run}.${s.seq + 2 + i}`);
  w.facade.forge(f.device, P, 'x', [], next);
  w.facade.skips = false;
  w.calm();
  w.clear(0);
  w.jump(181);
  w.calm();
  // The edit is not shown, but the admin finds it for its 180 days, and also
  // the version before it, which was good until now.
  const uid = shown(w, 'facade', 'y')!.uidTag;
  const now = w.facade.put(f.device, P, 'y', { uid, body: 1 }, {}).rev!;
  check(next.includes(now), 'another position', w);
  w.calm();
  for (const days of [0, 100, 79]) {
    w.jump(days);
    w.calm();
    cleanBoth(w);
    keeps(w, 'y', old, now);
  }
  w.jump(1);
  w.calm();
  cleanBoth(w);
  nowhere(w, 'y', old, now);
  // The forged one took `y` away from the phones, which is known.
  const list = w.failures.map((f) => `${f.code}: ${f.detail}`).join('; ');
  check(list === '', list, w);
});

Deno.test('73 a node skips the positions that a forged version names', () => {
  for (const role of ['home', 'facade'] as Role[]) {
    for (const cleared of [false, true]) {
      const { w, h, f } = apartClearing();
      w.setLink(true);
      put(w, h, 'y');
      put(w, h, 'z');
      syncAll(w);
      const { run, s } = w.node(role);
      const next = Array.from(
        { length: 90 },
        (_, i) => `${run}.${s.seq + 2 + i}`,
      );
      w.facade.forge(f.device, P, 'x', [], next);
      w.calm();
      if (cleared) w.clear(0);
      w.calm();
      const phone = role === 'home' ? h : f;
      const edited = put(w, phone, 'y');
      const made = put(w, phone, 'new');
      erase(w, phone, 'z');
      check(!next.includes(edited) && !next.includes(made), 'named', w);
      w.calm();
      bothShow(w, 'y', edited);
      bothShow(w, 'new', made);
      bothShow(w, 'z', undefined);
      settled(w);
    }
  }
});

Deno.test('74 a cleared conflict, and later edits of it that only the lost Facade had', () => {
  const { w, h, f, x } = apartClearing();
  w.setLink(true);
  const a = put(w, h, 'a');
  syncAll(w);
  w.forge(f, P, 0); // of `a`, over `x`
  syncAll(w);
  w.backup();
  put(w, f, 'a');
  put(w, f, 'a');
  w.calm();
  w.setLink(false);
  w.restore();
  const [forged] = conflicts(w, 'home', 'a');
  w.clear(0);
  w.cleanUp('facade', true); // the first of the two edits goes
  w.replaceFacade(); // and the second one with the whole Facade
  w.setLink(true);
  w.calm();
  // As before the forged one was cleared: `x` is in the history.
  bothShow(w, 'a', a);
  bothShow(w, 'x', undefined);
  isGone(w, 'a', forged);
  keeps(w, 'x', x);
  settled(w);
});

Deno.test('75 the same, and the later edit was cleared itself before it was lost', () => {
  const { w, h, f, x } = apartClearing();
  w.setLink(true);
  const a = put(w, h, 'a');
  syncAll(w);
  w.forge(f, P, 0); // of `a`, over `x`
  syncAll(w);
  w.backup();
  w.setLink(false);
  const later = put(w, f, 'a');
  put(w, h, 'a');
  w.setLink(true);
  w.calm();
  w.clear(0);
  w.calm();
  isGone(w, 'a', later);
  w.setLink(false);
  w.restore();
  const [forged] = conflicts(w, 'home', 'a');
  w.clear(0);
  w.replaceFacade();
  w.setLink(true);
  w.calm();
  bothShow(w, 'a', a);
  bothShow(w, 'x', undefined);
  isGone(w, 'a', forged);
  keeps(w, 'x', x);
  settled(w);
});

Deno.test('76 of a cleared conflict only the mark is left, and it still counts', () => {
  const { w, h, f, x } = apartClearing();
  w.setLink(true);
  const a = put(w, h, 'a');
  syncAll(w);
  w.backup();
  w.forge(f, P, 2, 0); // of `a`
  syncAll(w);
  w.clear(0);
  w.forge(f, P, 1, 1); // of `x`, over `a`: then `a` is in the history
  syncAll(w);
  w.clear(0);
  w.calm();
  w.setLink(false);
  w.restore();
  w.setLink(true);
  w.calm(); // Home gets both marks again, but not what they name
  w.replaceFacade();
  w.calm();
  bothShow(w, 'a', undefined);
  bothShow(w, 'x', x);
  keeps(w, 'a', a);
  settled(w);
});

Deno.test('77 a conflict cleared in a backup from before an old deletion', () => {
  const { w, h, f, x } = apartClearing();
  w.setLink(true);
  const a = put(w, h, 'a');
  syncAll(w);
  w.forge(f, P, 0); // of `a`, over `x`
  syncAll(w);
  w.backup();
  erase(w, h, 'a'); // and all that it had replaced
  w.calm();
  w.jump(181);
  w.calm();
  w.cleanUp('facade');
  w.calm();
  w.setLink(false);
  w.restore();
  w.clear(0);
  w.setLink(true);
  w.calm();
  // Nobody can know that `a` was deleted (10.2). But `x` was hidden before too.
  bothShow(w, 'a', a);
  bothShow(w, 'x', undefined);
  keeps(w, 'x', x);
  settled(w);
});

Deno.test('78 an unverified edit hides another event, below a newer version', () => {
  const { w, h, f } = apartClearing();
  const other = at(w, 2, 'home');
  w.setLink(true);
  put(w, h, 'a');
  syncAll(w);
  w.setLink(false);
  w.forge(f, P, 0); // of `a`, over `x`
  w.edit(f, P, 'a');
  w.sync(f, P, { read: false, invalid: true }); // so it replaces both
  w.replaceFacade(); // neither of them is left, only their marks in the ETag
  w.setLink(true);
  w.calm();
  w.setLink(false);
  w.edit(f, P, 'a');
  w.sync(f, P, { read: false, invalid: true });
  put(w, other, 'a');
  at(w, 2, 'facade');
  const last = put(w, other, 'a'); // on a version that is unknown there
  check(shown(w, 'facade', 'a')?.rev === last, 'another version', w);
  w.sync(other, P);
  check(!other.paths.get(P)!.items.has('x'), 'x is not hidden', w);
  w.setLink(true);
  w.calm();
  w.clear(0);
  w.calm();
  bothShow(w, 'a', last);
  settled(w);
});

Deno.test('79 a node cleans up what named its next positions, the other not yet', () => {
  for (const role of ['home', 'facade'] as Role[]) {
    const { w, h, f } = apartClearing();
    w.setLink(true);
    w.calm();
    const { run, s } = w.node(role);
    const next = Array.from(
      { length: 90 },
      (_, i) => `${run}.${s.seq + 2 + i}`,
    );
    w.facade.forge(f.device, P, 'x', [], next);
    w.calm();
    syncAll(w);
    erase(w, role === 'home' ? h : f, 'x');
    w.calm();
    w.jump(181);
    w.calm();
    w.cleanUp(role);
    w.calm();
    check(heldRevs(w, role, 'x').length === 0, 'nothing was cleaned up', w);
    const made = put(w, role === 'home' ? h : f, 'new');
    check(!next.includes(made), 'named', w);
    w.calm();
    bothShow(w, 'new', made);
    settled(w);
  }
});

Deno.test('80 a backup without a deletion, and right after it one with it', () => {
  const { w, f, lost } = conflict('facade');
  w.setLink(true);
  syncAll(w);
  w.backup(); // 0: without the deletion
  w.setLink(false);
  erase(w, f, 'x'); // it knows both versions
  w.clear(0); // Home has deleted the conflict before it learns of that
  w.setLink(true);
  w.calm();
  bothShow(w, 'x', undefined);
  w.backup(); // 1: with the deletion
  w.setLink(false);
  w.restore(0);
  w.restore(1);
  w.setLink(true);
  w.calm();
  w.jump(181);
  w.calm();
  for (const role of ['home', 'facade', 'facade'] as Role[]) {
    w.cleanUp(role);
    w.calm();
  }
  isGone(w, 'x', lost.at(-1)!);
  bothShow(w, 'x', undefined);
  settled(w);
});

/** Half a year with everything that cleans up. */
function halfAYear(w: World): void {
  w.jump(181);
  w.calm();
  cleanBoth(w);
}

Deno.test('81 nothing forged makes a calendar disappear', () => {
  for (const what of ['item', 'deleted', 'circle', 'both'] as const) {
    const { w, h, f } = apartClearing();
    w.setLink(true);
    syncAll(w);
    const id = w.home.s.paths.get(P)!;
    const { rev } = w.home.view(id).props!;
    w.facade.access(f.device, P); // chooses its key
    if (what === 'item' || what === 'both') {
      w.facade.forgeAny(id, 'item', [rev]);
    }
    if (what === 'deleted') w.facade.forgeAny(id, 'deleted', [rev]);
    if (what === 'circle' || what === 'both') {
      const { run, s } = w.facade;
      const [one, two] = [`${run}.${s.seq + 1}`, `${run}.${s.seq + 2}`];
      w.facade.skips = false; // a Facade that was taken over need not
      w.facade.forgeAny(id, 'props', [rev, two]);
      w.facade.forgeAny(id, 'props', [rev, one]);
    }
    const isThere = () => {
      const [here, there] = [w.home, w.facade].map((n) =>
        n.view(id).props?.rev
      );
      check(here === there, `${here} at Home, ${there} at the Facade`, w);
      // Of a circle one version is as good as another.
      const isGood = here === rev || what === 'circle' || what === 'both';
      check(here !== undefined && isGood, `${here} instead of ${rev}`, w);
      w.sync(h, P);
      check(h.paths.has(P), 'the phone has lost the calendar', w);
    };
    w.calm();
    isThere();
    w.clear(0);
    w.calm();
    isThere();
    halfAYear(w);
    isThere();
    // A change of the color ends it.
    w.setProps(h, P);
    const made = w.home.view(id).props!.rev;
    check(made !== rev, 'not changed', w);
    w.calm();
    // The old ones have been replaced only now, however old the mark is.
    for (const role of ['home', 'facade'] as Role[]) {
      w.cleanUp(role);
      w.calm();
      const all = [...w.node(role).s.held.get(id)?.values() ?? []].flat();
      const isHeld = all.some((one) => one.rev === rev);
      check(isHeld || what === 'circle' || what === 'both', 'gone', w);
    }
    halfAYear(w);
    check(w.facade.view(id).props?.rev === made, 'not at the Facade', w);
    settled(w);
  }
});

Deno.test('82 a backup from before an old deletion, and then one from after it', () => {
  const { w, h } = apartClearing();
  w.setLink(true);
  syncAll(w);
  w.backup(); // 0: before the deletion
  erase(w, h, 'x');
  w.calm();
  w.jump(181);
  w.calm();
  for (const role of ['home', 'facade', 'facade'] as Role[]) {
    w.cleanUp(role);
    w.calm();
  }
  w.backup(); // 1: long after it, so nothing is left of either
  w.restore(0);
  w.calm(); // `x` is back, which nobody can know (10.2)
  w.restore(1);
  w.calm(); // and now it comes from the Facade
  settled(w);
});

Deno.test('83 an event is hidden by a mark, and phones have seen it before', () => {
  const { w, h, f } = apartClearing();
  w.setLink(true);
  put(w, h, 'a');
  syncAll(w); // every phone has seen it
  w.backup();
  w.forge(f, P, 1, 1); // of `x`, over `a`
  w.calm();
  w.clear(0);
  w.calm();
  w.setLink(false);
  w.restore();
  w.setLink(true);
  w.calm(); // Home gets the mark again, but not the forged version
  w.replaceFacade();
  w.calm();
  bothShow(w, 'a', undefined);
  settled(w);
});
