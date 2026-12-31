// The fixed cases of section 13 of the Home-Facade API and of the model of the protocol, with two real stores. Each
// states what the design promises. The numbers are those of the model.
import { DISTANCE_MS } from '#altay/link/timing.ts';
import type { Cut, Mark, Position } from '#altay/contract/ids.ts';
import type { Plain } from '#altay/contract/revision.ts';
import { markOf } from '#altay/crypto/ids.ts';
import { run } from '#altay/store/database.ts';
import { readNode, type Role } from '#altay/store/log.ts';
import { tokenOf } from '#altay/store/token.ts';
import { type Held, PROPS } from './node.ts';
import { type Phone, revOf, World } from './world.ts';

const P = 'p0';
/** Only the random IDs and keys follow from it, and with them every order by ID. */
const SEED = Number(Deno.env.get('ALTAY_SEED') ?? 1);

function check(ok: boolean, what: string, w: World): void {
  if (ok) return;
  const link = JSON.stringify(w.home.home?.status);
  throw new Error(`${what}\n${w.story()}\n${link}`);
}

/** Every world is closed, also after a failure. */
function test(name: string, work: (open: Open) => Promise<void>): void {
  Deno.test(name, async () => {
    const worlds: World[] = [];
    const open = async () => {
      // Many worlds in one case would take much space.
      await worlds.pop()?.close();
      const w = await World.create({ seed: SEED, plain: true });
      worlds.push(w);
      return w;
    };
    try {
      await work(open);
    } finally {
      await worlds.pop()?.close();
    }
  });
}

type Open = () => Promise<World>;

function tick(w: World): void {
  w.time.advance(1000);
}

function at(w: World, index: number, role: Role): Phone {
  const phone = w.phones[index];
  phone.at = role;
  return phone;
}

/** The phone edits and sends, without a new listing. */
async function put(
  w: World,
  phone: Phone,
  name: string,
  uid?: string,
): Promise<Position> {
  tick(w);
  w.edit(phone, P, name, uid);
  await w.sync(phone, P, { read: false });
  await w.after();
  const etag = phone.paths.get(P)!.items.get(name)?.etag;
  return etag ? revOf(etag) : 'none';
}

async function erase(w: World, phone: Phone, name: string): Promise<void> {
  tick(w);
  w.erase(phone, P, name);
  await w.sync(phone, P, { read: false });
  await w.after();
}

async function syncAll(w: World): Promise<void> {
  await w.calm();
  for (const phone of w.phones) await w.sync(phone, P);
  await w.calm();
}

/** Fails when that never happens. */
/** Home goes there if it is not there already, and everything arrives in order. */
async function deliverUntil(w: World, is: () => boolean): Promise<void> {
  if (!is() && w.network.isQuiet()) await w.visit();
  for (let i = 0; i < 80 && !is(); i++) await w.deliver();
  check(is(), 'it never happens', w);
}

const idOf = (w: World) => w.home.picture.paths.get(P)!;

function shown(w: World, role: Role, name: string): Held | undefined {
  return w.node(role).view(idOf(w)).visible.get(name);
}

function conflicts(w: World, role: Role, name: string): Position[] {
  return w.node(role).choice(idOf(w), name).conflicts.map(({ rev }) => rev);
}

/** What the phone has of this item. */
function copyOf(phone: Phone, name: string): Position | undefined {
  const etag = phone.paths.get(P)?.items.get(name)?.etag;
  return etag ? revOf(etag) : undefined;
}

function bothShow(w: World, name: string, rev: Position | undefined): void {
  for (const role of ['home', 'facade'] as Role[]) {
    const r = shown(w, role, name)?.rev;
    check(r === rev, `${role} shows ${r} for ${name}, not ${rev}`, w);
  }
}

async function settled(w: World): Promise<void> {
  await w.settle();
  const list = w.failures.map((f) => `${f.code}: ${f.detail}`).join('; ');
  check(w.failures.length === 0, list, w);
}

/** Phone 0 at Home and phone 1 at the Facade both have `x`; the link is off. */
async function apart(
  open: Open,
): Promise<{ w: World; h: Phone; f: Phone; x: Position }> {
  const w = await open();
  const h = at(w, 0, 'home');
  const x = await put(w, h, 'x', 'ux');
  const f = at(w, 1, 'facade');
  await syncAll(w);
  await w.setLink(false);
  await w.visit(); // Now Home knows, and no read waits for the Facade.
  return { w, h, f, x };
}

test('1 Home wins a conflict and its current revision stays', async (open) => {
  const { w, h, f } = await apart(open);
  const theirs = await put(w, f, 'x');
  const ours = await put(w, h, 'x');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', ours);
  check(conflicts(w, 'home', 'x').includes(theirs), 'loser not listed', w);
  await settled(w);
});

test('2 edited twice on the Facade, deleted at Home meanwhile', async (open) => {
  const { w, h, f } = await apart(open);
  await put(w, f, 'x');
  const last = await put(w, f, 'x');
  await erase(w, h, 'x');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', last);
  await settled(w);
});

test('3 edit at Home while the version of the Facade is deleted there', async (open) => {
  const { w, h, f } = await apart(open);
  await put(w, f, 'x');
  const ours = await put(w, h, 'x');
  at(w, 1, 'home');
  await erase(w, f, 'x');
  // 7.2: the deletion loses at once against an edit the phone has not seen.
  check(shown(w, 'home', 'x')?.rev === ours, 'the other edit is gone', w);
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', ours);
  await settled(w);
});

test('4 Home restored, the Facade has several unprocessed edits', async (open) => {
  const { w, h, f } = await apart(open);
  await w.setLink(true);
  await w.calm();
  w.backup();
  await put(w, h, 'y');
  await w.calm();
  await w.setLink(false);
  await put(w, f, 'x');
  await put(w, f, 'x');
  const last = await put(w, f, 'x');
  await w.restore();
  await w.setLink(true);
  await w.calm();
  check(w.network.fullExchanges > 1, 'the rollback was not noticed', w);
  bothShow(w, 'x', last);
  await settled(w);
});

test('5 Home restored, deletion at the Facade against an edit', async (open) => {
  const { w, h, f } = await apart(open);
  const ours = await put(w, h, 'x');
  w.backup();
  await put(w, h, 'y');
  await w.sync(h, P);
  await erase(w, f, 'x');
  await w.restore();
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', ours);
  await settled(w);
});

test('6 Home restored from before a device was removed', async (open) => {
  const w = await open();
  await w.calm();
  w.backup();
  await w.removeDevice(w.phones[2]);
  await w.after();
  await w.calm();
  await w.restore();
  await w.after();
  await w.calm();
  for (const node of [w.home, w.facade]) {
    check(
      node.access(w.phones[2].device, P) === 401,
      `d2 still works at ${node.role}`,
      w,
    );
  }
  await settled(w);
});

test('7 a delayed copy of an old first push', async (open) => {
  const w = await open();
  const h = at(w, 0, 'home');
  await put(w, h, 'x');
  const push = () => w.network.queue.find((e) => e.name === 'push');
  await deliverUntil(w, () => push() !== undefined);
  const old = push()!;
  await w.calm();
  const last = await put(w, h, 'x');
  await w.calm();
  const processed = w.facade.cuts.processed;
  w.network.queue.push(old);
  await w.calm();
  check(w.facade.cuts.processed === processed, 'the old copy had an effect', w);
  bothShow(w, 'x', last);
  await settled(w);
});

test('8 the Facade is away for longer than deletions are kept', async (open) => {
  const { w, h } = await apart(open);
  await erase(w, h, 'x');
  await w.jump(200);
  await w.cleanUp('home');
  await w.cleanUp('facade');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', undefined);
  await settled(w);
});

test('9 an old ETag from before a restart of the other node', async (open) => {
  const { w, f } = await apart(open);
  await put(w, f, 'x');
  const old = f.paths.get(P)!.items.get('x')!.etag;
  await w.crash('facade');
  const last = await put(w, f, 'x');
  await w.setLink(true);
  await w.calm();
  const other = at(w, 2, 'home');
  other.paths.get(P)!.items.set('x', { etag: old, uid: 'ux', dirty: 'edit' });
  await w.sync(other, P, { read: false });
  check(copyOf(other, 'x') === revOf(old!), 'not refused', w);
  bothShow(w, 'x', last);
  await settled(w);
});

test('10 a push interrupted between two pages, then a crossing', async (open) => {
  const { w, h } = await apart(open);
  await put(w, h, 'a');
  await put(w, h, 'b');
  await put(w, h, 'c');
  await put(w, h, 'x');
  await w.sync(h, P);
  await w.setLink(true);
  await deliverUntil(w, () => shown(w, 'facade', 'a') !== undefined);
  await w.setLink(false);
  check(!shown(w, 'facade', 'c'), 'the push was not split', w);
  at(w, 0, 'facade');
  const mine = await put(w, h, 'x');
  check(shown(w, 'facade', 'x')?.rev === mine, 'crossing edit not shown', w);
  await w.sync(h, P);
  check(h.paths.get(P)!.items.has('c'), 'the phone went back', w);
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', mine);
  check(conflicts(w, 'home', 'x').length === 0, 'needless conflict', w);
  await settled(w);
});

test('11 Home restored and restarted several times', async (open) => {
  const { w, h, f } = await apart(open);
  await w.setLink(true);
  await w.calm();
  w.backup();
  await put(w, h, 'y');
  await w.calm();
  await w.setLink(false);
  const theirs = await put(w, f, 'x');
  await w.restore();
  await put(w, w.phones[2], 'z', 'uz');
  await w.crash('home');
  await put(w, w.phones[2], 'q', 'uq');
  await w.restore();
  await w.crash('home');
  const last = await put(w, h, 's');
  await w.crash('home');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', theirs);
  bothShow(w, 's', last);
  await settled(w);
});

test('12 one UID under two names, the link fails before that', async (open) => {
  const { w, h, f } = await apart(open);
  await put(w, h, 'one', 'same');
  const later = await put(w, f, 'two', 'same');
  await w.setLink(true);
  await w.deliver();
  await w.deliver();
  await w.deliver();
  await w.setLink(false);
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'two', later);
  bothShow(w, 'one', undefined);
  await settled(w);
});

test('13 an entry that fails verification', async (open) => {
  const { w, f, x } = await apart(open);
  const id = idOf(w);
  const props = w.home.view(id).props!.rev;
  tick(w);
  w.edit(f, P, 'x');
  await w.sync(f, P, { read: false, invalid: true });
  await w.setProps(f, P, true);
  await w.setLink(true);
  await w.calm();
  check(w.home.picture.quarantined.size === 2, 'not in quarantine', w);
  bothShow(w, 'x', x);
  check(w.facade.view(id).props?.rev === props, 'the calendar is gone', w);
  await settled(w);
});

test('14 edits with the old and the new key in any order', async (open) => {
  for (const reversed of [false, true]) {
    const { w, h, f } = await apart(open);
    const theirs = await put(w, f, 'x');
    await w.replaceKey(P);
    const ours = await put(w, h, 'y');
    await w.setLink(true);
    for (let i = 0; i < 40; i++) {
      await w.deliver(reversed ? w.network.queue.length - 1 : 0);
    }
    await w.calm();
    bothShow(w, 'x', theirs);
    bothShow(w, 'y', ours);
    const later = await put(w, f, 'x');
    await w.calm();
    bothShow(w, 'x', later);
    const keys = [theirs, ours, later].map((rev) =>
      [...w.home.picture.held.values()].flatMap((names) =>
        [...names.values()].flat()
      )
        .find((r) => r.rev === rev)!.key
    );
    const [first, second] = w.home.picture.roots.get(idOf(w))!;
    check(keys.join() === `${first},${second},${second}`, `keys ${keys}`, w);
    await settled(w);
  }
});

test('15 two phones, one event, the Facade alone, one old copy', async (open) => {
  const { w, f } = await apart(open);
  const other = at(w, 2, 'facade');
  const first = await put(w, f, 'x');
  await put(w, other, 'x');
  check(shown(w, 'facade', 'x')?.rev === first, 'the old copy won', w);
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', first);
  await settled(w);
});

test('16 the winner of a conflict is deleted', async (open) => {
  const { w, h, f } = await apart(open);
  await put(w, f, 'x');
  await put(w, h, 'x');
  await w.setLink(true);
  await w.calm();
  check(conflicts(w, 'home', 'x').length === 1, 'no conflict', w);
  await erase(w, h, 'x');
  await w.calm();
  bothShow(w, 'x', undefined);
  await settled(w);
});

test('17 a visible item with a hidden duplicate is deleted', async (open) => {
  const { w, h, f } = await apart(open);
  await put(w, f, 'two', 'same');
  await put(w, h, 'one', 'same');
  await w.setLink(true);
  await w.calm();
  const id = idOf(w);
  check(w.home.view(id).hidden.length === 1, 'nothing is hidden', w);
  await erase(w, h, 'one');
  await w.calm();
  bothShow(w, 'one', undefined);
  bothShow(w, 'two', undefined);
  await settled(w);
});

test('18 a crossing deletion of a version lost with a Facade', async (open) => {
  const { w, f } = await apart(open);
  await put(w, f, 'x');
  at(w, 1, 'home');
  await erase(w, f, 'x');
  await w.replaceFacade();
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', undefined);
  await w.jump(181);
  await w.cleanUp('home');
  await w.cleanUp('facade');
  bothShow(w, 'x', undefined);
  await settled(w);
});

test('19 Home restored twice from the same backup', async (open) => {
  const { w, h } = await apart(open);
  w.backup();
  await w.setLink(true);
  const last = await put(w, h, 'x');
  await w.calm();
  for (let i = 0; i < 2; i++) {
    await w.restore();
    await w.setLink(false);
    await w.setLink(true);
    await w.calm();
    bothShow(w, 'x', last);
  }
  await settled(w);
});

test('19b the same after an edit during the full exchange', async (open) => {
  const { w, h } = await apart(open);
  w.backup();
  await w.setLink(true);
  await put(w, h, 'x');
  await w.calm();
  await w.restore();
  await w.setLink(false);
  await w.setLink(true);
  await deliverUntil(w, () => w.phase === 'all');
  const during = await put(w, h, 'y');
  await deliverUntil(w, () => shown(w, 'facade', 'y') !== undefined);
  check(!w.isQuiet(), 'the exchange was over already', w);
  await w.restore();
  await w.setLink(false);
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'y', during);
  await settled(w);
});

test('20 a restored Home with an admin change to push', async (open) => {
  const { w, f } = await apart(open);
  await w.setLink(true);
  await w.calm();
  w.backup();
  const theirs = await put(w, f, 'x');
  await w.calm();
  await w.setLink(false);
  await w.restore();
  await w.replaceKey(P);
  await w.switchAccess(w.phones[2], 'p1');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', theirs);
  const p1 = w.facade.accessOf(w.phones[2].device).get('p1');
  check(p1 === undefined, 'the admin change is lost', w);
  await settled(w);
});

test('21 a deletion on the other node, clean-up on one side only', async (open) => {
  for (const cleaner of ['home', 'facade'] as Role[]) {
    const { w, h } = await apart(open);
    await put(w, h, 'y');
    await w.sync(h, P);
    at(w, 0, 'facade');
    await erase(w, h, 'y');
    await w.setLink(true);
    const id = idOf(w);
    // Home learns of the deletion, but the Facade confirms nothing.
    await deliverUntil(w, () => {
      w.network.queue = w.network.queue.filter((e) => e.name !== 'push');
      return shown(w, 'home', 'y') === undefined;
    });
    await w.setLink(false);
    await w.jump(181);
    await w.cleanUp(cleaner);
    check(!w.home.view(id).visible.has('y'), 'y is back at Home', w);
    await w.setLink(true);
    await w.calm();
    bothShow(w, 'y', undefined);
    await settled(w);
  }
});

test('22 a read on an idle link', async (open) => {
  const { w, h } = await apart(open);
  w.backup();
  const last = await put(w, h, 'x');
  await w.sync(h, P);
  await w.setLink(true);
  await w.calm();
  await w.restore();
  await w.setLink(false);
  await w.setLink(true);
  await w.calm();
  const { answers } = h;
  // Not directly after the visit before.
  w.time.advance(DISTANCE_MS);
  const { clock } = w;
  await w.sync(h, P);
  while (w.network.queue.length > 0) await w.deliver();
  check(h.answers > answers && w.clock === clock, 'no answer', w);
  check(copyOf(h, 'x') === last, 'old state', w);
  await settled(w);
});

test('22b an older reply is still on the way', async (open) => {
  const { w, h } = await apart(open);
  await w.setLink(true);
  await w.calm();
  await put(w, h, 'x'); // its push says that this is `head`
  const push = () => w.network.queue.findIndex((e) => e.name === 'push');
  await deliverUntil(w, () => push() >= 0);
  const last = await put(w, h, 'x');
  await w.sync(h, P);
  at(w, 0, 'facade');
  const { answers } = h;
  // Nobody can ask Home from there, so it gets 503, also when an older push has arrived.
  await w.sync(h, P);
  await w.deliver(push());
  await w.sync(h, P);
  check(h.wait === null && h.answers === answers, 'not refused', w);
  check(copyOf(h, 'x') === last, 'went back', w);
  await w.calm();
  await w.sync(h, P);
  check(h.answers > answers, 'still refused', w);
  check(copyOf(h, 'x') === last, 'old state', w);
  await settled(w);
});

test('22c the same at Home', async (open) => {
  const { w, h, f } = await apart(open);
  await w.setLink(true);
  await w.calm();
  h.paths.get(P)!.token = null; // so that its listing asks the Facade
  w.time.advance(DISTANCE_MS);
  await w.sync(h, P);
  check(h.wait !== null, 'the read does not wait', w);
  // The Facade answers, and the answer stays on the way.
  const { network } = w;
  const request = () => network.queue.findIndex((e) => e.to === 'facade');
  for (let i = 0; i < 80 && request() >= 0; i++) await w.deliver(request());
  check(network.queue.at(-1)?.name === 'changes', 'no reply is there', w);
  const last = await put(w, f, 'x');
  await w.sync(f, P);
  at(w, 1, 'home');
  f.wait = null;
  // With a refused token it would ask twice, which hides the first answer.
  f.paths.get(P)!.token = null;
  await w.sync(f, P);
  const n = f.answers;
  check(f.wait !== null, 'the read does not wait', w);
  for (let i = network.queue.length; i > 0; i--) await w.deliver();
  check(f.answers === n, 'an older reply was enough', w);
  await w.calm();
  check(copyOf(f, 'x') === last, 'old state', w);
  await settled(w);
});

test('23 a new calendar, then a phone crossing', async (open) => {
  const { w, h } = await apart(open);
  await w.addCollection('p2');
  await w.sync(h, 'p2');
  w.edit(h, 'p2', 'party');
  await w.sync(h, 'p2');
  at(w, 0, 'facade');
  await w.sync(h, 'p2');
  check(h.paths.get('p2')?.items.size === 1, 'the calendar is gone', w);
  await w.setLink(true);
  await w.sync(h, 'p2');
  check(h.wait === null, 'the read waits', w); // 503: nobody can ask Home from there.
  check(h.paths.get('p2')?.items.size === 1, 'the calendar is gone', w);
  await w.calm();
  check(h.paths.get('p2')?.items.size === 1, 'the calendar is gone', w);
  await settled(w);
});

test('24 access changed on both sides of a restore', async (open) => {
  const w = await open();
  await w.calm();
  w.backup();
  await w.switchAccess(w.phones[1], 'p0');
  const lost = w.home.versionOf(w.phones[1].device);
  await w.after();
  await w.calm();
  await w.restore();
  await w.switchAccess(w.phones[1], 'p1');
  const again = w.home.versionOf(w.phones[1].device);
  check(lost === again, 'the versions are not equal', w);
  await w.after();
  await w.calm();
  for (const node of [w.home, w.facade]) {
    const access = node.accessOf(w.phones[1].device);
    const version = node.versionOf(w.phones[1].device);
    check(access.size === 0, `${node.role} gives access`, w);
    check(version > lost, 'the version did not grow', w);
  }
  await settled(w);
});

test('25 a phone drops an event that was lost with a node', async (open) => {
  const { w, h, f } = await apart(open);
  await w.sync(f, P);
  await put(w, f, 'a'); // no refresh after this
  at(w, 1, 'home');
  await w.replaceFacade();
  await w.setLink(true);
  await w.calm();
  await w.sync(f, P);
  await w.calm();
  check(!f.paths.get(P)!.items.has('a'), 'phone1 keeps a', w);
  await w.sync(h, P);
  await w.setLink(false);
  w.backup();
  await put(w, h, 'b'); // the Facade never gets it
  await w.restore();
  await w.setLink(true);
  await w.calm();
  await w.sync(h, P);
  await w.calm();
  check(!h.paths.get(P)!.items.has('b'), 'phone0 keeps b', w);
  await settled(w);
});

test('26 renamed on one node, then edited on the other', async (open) => {
  const { w, h } = await apart(open);
  tick(w);
  await w.move(h, P, 'x', P, 'y');
  await w.sync(h, P);
  at(w, 0, 'facade');
  const last = await put(w, h, 'y');
  check(shown(w, 'facade', 'y')?.rev === last, 'the edit is not shown', w);
  check(!shown(w, 'facade', 'x'), 'the event is there twice', w);
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', undefined);
  bothShow(w, 'y', last);
  await settled(w);
});

/** The log of the Facade gets through up to `cut`, and that of Home does not: each page of it is lost, and the visit with it. */
async function confirmOnly(w: World, cut: Cut): Promise<void> {
  for (let i = 0; i < 60 && w.facade.cuts.confirmed !== cut; i++) {
    w.network.queue = w.network.queue.filter((e) => e.name !== 'push');
    if (w.network.isStuck()) {
      await w.abandon();
      await w.visit();
    } else await w.deliver();
  }
}

test('27 clean-up while the named version is still at the other node', async (open) => {
  const { w, h } = await apart(open);
  await put(w, h, 'y');
  await w.sync(h, P);
  at(w, 0, 'facade');
  await erase(w, h, 'y');
  const gone = w.facade.head;
  await w.setLink(true);
  await confirmOnly(w, gone);
  check(w.facade.cuts.confirmed === gone, 'the deletion is not confirmed', w);
  await w.setLink(false);
  await w.jump(181);
  await w.cleanUp('facade');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'y', undefined);
  await settled(w);
});

test('28 a backup between a restore and the end of the exchange', async (open) => {
  for (const phase of ['hello', 'all', 'merge', 'resume', 'normal']) {
    const { w, h } = await apart(open);
    w.backup();
    await w.setLink(true);
    const last = await put(w, h, 'x');
    await w.removeDevice(w.phones[2]);
    await w.after();
    await w.calm();
    await w.restore();
    await w.setLink(false);
    await w.setLink(true);
    for (let i = 0; i < 60 && w.phase !== phase; i++) await w.deliver();
    check(w.phase === phase, `never in ${phase}`, w);
    w.backup();
    await w.calm();
    await w.restore(1);
    await w.setLink(false);
    await w.setLink(true);
    await w.calm();
    bothShow(w, 'x', last);
    check(
      !w.home.picture.devices.has(w.phones[2].device),
      'd2 has access again',
      w,
    );
    await settled(w);
  }
});

test('29 history shortened, then an unverified edit is rejected', async (open) => {
  for (const days of [0, 181]) {
    const { w, f, x } = await apart(open);
    tick(w);
    w.edit(f, P, 'x');
    await w.sync(f, P, { read: false, invalid: true });
    if (days > 0) await w.jump(days);
    await w.cleanUp('facade', days === 0);
    await w.setLink(true);
    await w.calm();
    bothShow(w, 'x', x);
    await settled(w);
  }
});

test('30 a key replaced before and after a restore', async (open) => {
  const { w, h, f } = await apart(open);
  await w.setLink(true);
  await w.calm();
  w.backup();
  await w.replaceKey(P);
  const old = await put(w, h, 'x');
  await w.calm();
  await w.setLink(false);
  await w.restore();
  await w.replaceKey(P);
  const later = await put(w, h, 'y');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', old);
  bothShow(w, 'y', later);
  await w.sync(f, P);
  await w.calm();
  const last = await put(w, f, 'x');
  await w.calm();
  bothShow(w, 'x', last);
  // Listing reads every item with the keys of that phone.
  for (const role of ['home', 'facade'] as Role[]) {
    for (const index of [0, 1, 2]) {
      const phone = at(w, index, role);
      phone.paths.clear();
      await w.sync(phone, P);
      await w.calm();
      check(copyOf(phone, 'x') === last, `phone${index} has no x`, w);
      check(w.failures.length === 0, `phone${index} cannot open it`, w);
    }
  }
  await settled(w);
});

test('31 a deletion names a lost version, the one before is unknown', async (open) => {
  const { w, h } = await apart(open);
  await put(w, h, 'y');
  w.backup();
  await put(w, h, 'y');
  await w.sync(h, P);
  await w.restore();
  at(w, 0, 'facade');
  await erase(w, h, 'y');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'y', undefined);
  await w.crash('home');
  await w.jump(181);
  await w.cleanUp('home');
  await w.cleanUp('facade');
  await w.calm();
  bothShow(w, 'y', undefined);
  await settled(w);
});

test('32 access changed before, after and since a backup', async (open) => {
  for (const when of ['before', 'after', 'since']) {
    for (const gives of [false, true]) {
      const { w, h } = await apart(open);
      await w.setLink(true);
      if (gives) await w.switchAccess(w.phones[2], 'p1');
      await w.after();
      await w.calm();
      const change = async () => {
        await w.switchAccess(w.phones[2], 'p1');
        await w.after();
      };
      if (when === 'before') {
        await w.setLink(false);
        await change();
      }
      w.backup();
      if (when === 'after') {
        await change();
        await w.calm();
      }
      await w.setLink(true);
      await put(w, h, 'x'); // lost with the restore, but the Facade has it
      if (when !== 'before') await w.calm();
      await w.setLink(false);
      await w.restore();
      if (when === 'since') await change();
      await w.setLink(true);
      await w.calm();
      for (const node of [w.home, w.facade]) {
        const has = node.accessOf(w.phones[2].device).has('p1');
        if (!gives) check(!has, `taken ${when}: ${node.role} gives it`, w);
        else {
          const listed = w.grants.some((g) =>
            g.device === w.phones[2].device && g.gives && g.listed
          );
          check(has || listed, `given ${when}: gone, not listed`, w);
        }
      }
      await settled(w);
    }
  }
});

test('33 a full exchange interrupted after each step', async (open) => {
  for (const fresh of [false, true]) {
    for (let steps = 0; steps < 14; steps++) {
      const { w, h } = await apart(open);
      await w.setLink(true);
      await w.calm();
      w.backup();
      const last = await put(w, h, 'x');
      await w.calm();
      await w.setLink(false);
      if (fresh) await w.replaceFacade();
      else await w.restore();
      await w.setLink(true);
      for (let i = 0; i < steps; i++) await w.deliver();
      await w.setLink(false);
      await w.switchAccess(w.phones[2], 'p1');
      await w.addCollection('p2');
      await w.setLink(true);
      await w.calm();
      bothShow(w, 'x', last);
      for (const node of [w.home, w.facade]) {
        const taken = !(node.accessOf(w.phones[2].device).has('p1'));
        const given = node.accessOf(w.phones[0].device).has('p2');
        const what = `${fresh ? 'new Facade' : 'restore'}, ${steps} messages`;
        check(taken, `${what}: ${node.role} gives p1 to d2`, w);
        check(given, `${what}: ${node.role} has no p2 for d0`, w);
      }
      await settled(w);
    }
  }
});

test('34 a calendar removed and created again during an outage', async (open) => {
  const { w, h } = await apart(open);
  at(w, 1, 'home');
  await w.removeCollection('p1');
  await w.addCollection('p1');
  const path = [...w.home.picture.paths.keys()].find((p) =>
    p.startsWith('p1')
  )!;
  await w.sync(h, path);
  w.edit(h, path, 'a');
  await w.sync(h, path);
  at(w, 0, 'facade');
  w.edit(h, path, 'b');
  await w.sync(h, path);
  await w.setLink(true);
  await w.calm();
  await w.sync(h, path);
  await w.calm();
  check(h.paths.get(path)?.items.has('a') ?? false, 'a is gone', w);
  await settled(w);
});

test('35 a new key, the link fails between two records', async (open) => {
  const { w, f } = await apart(open);
  await w.replaceKey(P);
  const id = idOf(w);
  await w.setLink(true);
  // Home writes the records in the order of the IDs, which are random.
  const [first, , last] = [...w.phones]
    .sort((a, b) => a.device < b.device ? -1 : 1);
  const has = ({ device }: Phone) =>
    w.facade.keyringOf(device)!.collections.find((one) => one.id === id)!.seals
      .length === 2;
  for (let i = 0; i < 60 && !has(first); i++) await w.deliver();
  await w.setLink(false);
  check(
    has(first) && !has(last),
    'all records came at once',
    w,
  );
  first.at = last.at = 'facade';
  await put(w, first, 'y');
  await w.sync(last, P);
  await w.sync(f, P);
  check(w.failures.length === 0, 'a phone cannot open y', w);
  await w.setLink(true);
  await w.calm();
  await put(w, first, 'z');
  await w.calm();
  await settled(w);
});

test('36 a lost run of which only a part reached the Facade', async (open) => {
  for (const place of ['home', 'facade'] as Role[]) {
    const { w, h } = await apart(open);
    await w.setLink(true);
    await w.calm();
    w.backup();
    await put(w, h, 'x');
    await w.calm();
    await w.setLink(false);
    await put(w, h, 'x'); // never leaves Home
    await w.sync(h, P);
    await w.restore();
    at(w, 0, place);
    await erase(w, h, 'x');
    await w.setLink(true);
    await w.calm();
    bothShow(w, 'x', undefined);
    await w.jump(181);
    await w.cleanUp('home');
    await w.cleanUp('facade');
    await w.calm();
    bothShow(w, 'x', undefined);
    await settled(w);
  }
});

test('36b a calendar that nobody can open is given up, and the exchange goes on', async (open) => {
  const { w, h } = await apart(open);
  w.backup();
  await put(w, h, 'x');
  await w.addCollection('p2');
  await w.setLink(true);
  const id = w.home.picture.paths.get('p2')!;
  for (let i = 0; i < 20 && !w.facade.picture.held.has(id); i++) {
    await w.deliver();
  }
  const known = w.phones.some(({ device }) =>
    w.facade.accessOf(device).has('p2')
  );
  check(!known, 'a record came with it', w);
  await w.setLink(false);
  await w.restore();
  await w.setLink(true);
  check(await w.calm(), 'no rest', w);
  check(w.given.get(id) === 'root is lost', 'it was not given up', w);
  check(!w.facade.picture.held.has(id), 'the Facade keeps it', w);
  await settled(w);
});

test('37 many edits on top of a version that is lost for good', async (open) => {
  const { w, h, f } = await apart(open);
  await put(w, h, 'x'); // phone1 never sees it
  await put(w, f, 'x');
  await w.replaceFacade();
  at(w, 1, 'home');
  await w.setLink(true);
  await w.calm();
  let last = '';
  for (let i = 0; i < 130; i++) last = await put(w, f, 'x');
  await w.calm();
  bothShow(w, 'x', last);
  check(conflicts(w, 'home', 'x').length === 0, 'conflicts stay', w);
  const id = idOf(w);
  for (const node of [w.home, w.facade]) {
    const lists = node.revisions(id, 'x').map((r) => r.replaces.length);
    check(Math.max(...lists) <= 100, 'a list has more than 100 marks', w);
  }
  await w.jump(181);
  await w.cleanUp('home');
  await w.cleanUp('facade');
  for (const node of [w.home, w.facade]) {
    const left = node.revisions(id, 'x').length;
    check(left === 1, `${node.role} keeps ${left} versions`, w);
  }
  bothShow(w, 'x', last);
  await settled(w);
});

test('38 a phone away for more than 180 days', async (open) => {
  for (const role of ['home', 'facade'] as Role[]) {
    const { w, h, f } = await apart(open);
    await w.setLink(true);
    await w.calm();
    const away = at(w, 2, role);
    await w.sync(away, P);
    await w.calm();
    check(away.paths.get(P)!.items.has('x'), 'x never arrived', w);
    await erase(w, role === 'home' ? h : f, 'x');
    await w.calm();
    await w.jump(181);
    await w.cleanUp('home');
    await w.cleanUp('facade');
    await w.calm();
    await w.sync(away, P);
    await w.calm();
    check(!away.paths.get(P)!.items.has('x'), 'the phone keeps x', w);
    await settled(w);
  }
});

test('39 more than 100 edits, some of them not yet shared', async (open) => {
  for (const ends of ['edited', 'deleted']) {
    for (const messages of [0, 6, 20, 60]) {
      const { w, f } = await apart(open);
      let last: string | undefined;
      for (let i = 0; i < 150; i++) last = await put(w, f, 'x');
      await w.setLink(true);
      for (let i = 0; i < messages; i++) await w.deliver();
      await w.setLink(false);
      await w.cleanUp('facade', true);
      for (let i = 0; i < 10; i++) last = await put(w, f, 'x');
      if (ends === 'deleted') {
        await erase(w, f, 'x');
        last = undefined;
      }
      await w.cleanUp('facade', true);
      await w.setLink(true);
      await w.calm();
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
        await w.jump(days);
        await w.cleanUp('home');
        await w.cleanUp('facade');
        await w.calm();
        show();
      }
      await settled(w);
    }
  }
});

/** Delivers until the link is in this phase. */
async function until(w: World, phase: string): Promise<void> {
  for (let i = 0; i < 80 && w.phase !== phase; i++) await w.deliver();
  check(w.phase === phase, `never in ${phase}`, w);
}

test('40 the exchange stops after part of merge, then a restore', async (open) => {
  for (const fresh of [false, true]) {
    for (let steps = 0; steps < 10; steps++) {
      const { w, h } = await apart(open);
      await w.setLink(true);
      await w.calm();
      w.backup();
      const last = await put(w, h, 'x');
      await w.calm();
      await w.setLink(false);
      if (fresh) {
        await w.replaceFacade();
        w.backup();
      } else await w.restore();
      await w.setLink(true);
      await until(w, 'all');
      await w.removeDevice(w.phones[2]);
      await w.switchAccess(w.phones[1], 'p1');
      await put(w, h, 'y');
      await until(w, 'merge');
      for (let i = 0; i < steps; i++) await w.deliver();
      await w.setLink(false);
      const told = w.facade.picture.removedDevices.has(w.phones[2].device);
      await w.restore(fresh ? 1 : 0);
      await w.setLink(true);
      await w.calm();
      const what = `${fresh ? 'new Facade' : 'restore'}, ${steps} messages`;
      if (told) {
        check(
          !w.home.picture.devices.has(w.phones[2].device),
          `${what}: d2 is back`,
          w,
        );
        const p1 = w.home.accessOf(w.phones[1].device).has('p1');
        check(!p1, `${what}: d1 has p1 again`, w);
      }
      bothShow(w, 'x', last);
      await settled(w);
    }
  }
});

test('41 the exchange stops while pages are put aside', async (open) => {
  for (const then of ['nothing', 'crash', 'unpair', 'replace', 'restore']) {
    const { w, h, f, x } = await apart(open);
    await w.setLink(true);
    await w.calm();
    w.backup();
    const last = await put(w, h, 'x');
    await w.addCollection('p2');
    await w.after();
    await w.calm();
    await w.setLink(false);
    await w.sync(f, P);
    await put(w, f, 'x');
    await w.restore();
    await w.setLink(true);
    await until(w, 'all');
    await w.deliver();
    await w.deliver();
    check(w.phase === 'all', 'all pages came at once', w);
    const same = shown(w, 'home', 'x')?.rev === x;
    check(same && !w.home.picture.paths.has('p2'), 'a page is visible', w);
    await w.setLink(false);
    if (then === 'crash') await w.crash('home');
    if (then === 'restore') await w.restore();
    if (then === 'unpair') await w.unpair();
    if (then === 'replace') await w.replaceFacade();
    check(shown(w, 'home', 'x')?.rev === x, 'Home has changed', w);
    await w.setLink(true);
    await w.calm();
    if (then === 'nothing' || then === 'crash' || then === 'restore') {
      check(shown(w, 'home', 'x')?.rev !== last, 'the edit is missing', w);
      check(w.home.picture.paths.has('p2'), 'p2 is missing', w);
    }
    await settled(w);
  }
});

test('42 an unverified edit in a full exchange', async (open) => {
  const { w, h, f } = await apart(open);
  const id = idOf(w);
  const props = w.home.view(id).props!.rev;
  await w.setLink(true);
  await w.calm();
  w.backup();
  const last = await put(w, h, 'x');
  await w.calm();
  await w.setLink(false);
  await w.sync(f, P);
  tick(w);
  w.edit(f, P, 'x');
  await w.sync(f, P, { read: false, invalid: true });
  await w.setProps(f, P, true);
  await w.restore();
  await w.setLink(true);
  await w.calm();
  check(w.network.fullExchanges > 1, 'the rollback was not noticed', w);
  bothShow(w, 'x', last);
  check(w.facade.view(id).props?.rev === props, 'the calendar is gone', w);
  await settled(w);
});

test('42b an unverified edit between confirmation and rejection', async (open) => {
  const { w, f } = await apart(open);
  const good = await put(w, f, 'x');
  await w.sync(f, P);
  tick(w);
  w.edit(f, P, 'x');
  await w.sync(f, P, { read: false, invalid: true });
  const bad = w.facade.head;
  await w.setLink(true);
  await confirmOnly(w, bad);
  check(w.facade.cuts.confirmed === bad, 'never confirmed', w);
  await w.cleanUp('facade', true);
  await w.setLink(false);
  await w.jump(181);
  await w.cleanUp('facade');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', good);
  await settled(w);
});

test('43 saved at Home, Home restored, refreshed at the Facade', async (open) => {
  const { w, f } = await apart(open);
  await w.setLink(true);
  await w.calm();
  await w.sync(f, P);
  await w.calm();
  await w.setLink(false);
  w.backup();
  at(w, 1, 'home');
  await put(w, f, 'b');
  await w.restore();
  at(w, 1, 'facade');
  await w.setLink(true);
  await w.calm();
  await w.sync(f, P);
  await w.calm();
  check(!f.paths.get(P)!.items.has('b'), 'the phone keeps b', w);
  await settled(w);
});

test('44 both nodes restart in turn many times', async (open) => {
  const { w } = await apart(open);
  await w.setLink(true);
  await syncAll(w);
  const lists = () => Math.max(...w.phones.map((p) => p.fullLists));
  const before = lists();
  const restarts = 40;
  for (let i = 0; i < restarts; i++) {
    await w.crash(i % 2 ? 'home' : 'facade');
    await w.after();
    await syncAll(w);
    await syncAll(w);
  }
  const after = lists();
  check(after - before <= 2 * restarts, `${after - before} full lists`, w);
  for (let i = 0; i < 20; i++) {
    await w.setLink(false);
    await w.setLink(true);
    await syncAll(w);
  }
  check(lists() === after, 'full lists without a restart', w);
  await settled(w);
});

test('45 merge stops after each page, then Home is restored', async (open) => {
  for (const again of [0, 1]) {
    for (let pages = 0; pages < 6; pages++) {
      const { w, h, f } = await apart(open);
      await w.setLink(true);
      await w.calm();
      w.backup(); // 0: has `x`
      const last = await put(w, h, 'x');
      await erase(w, h, 'x');
      await w.calm();
      w.backup(); // 1: has the deletion too
      for (const name of ['a', 'b', 'c', 'd']) await put(w, h, name);
      await w.calm();
      await syncAll(w);
      await w.jump(181);
      await w.cleanUp('facade');
      await w.calm();
      await w.setLink(false);
      await w.restore(1);
      await w.setLink(true);
      await until(w, 'merge');
      for (let i = 0; i < 2 * pages && w.phase === 'merge'; i++) {
        await w.deliver();
        await w.sync(f, P);
        check(!f.paths.get(P)!.items.has('x'), `x after ${i} messages`, w);
      }
      await w.setLink(false);
      await w.sync(f, P);
      await w.restore(again);
      at(w, 1, 'home');
      await w.sync(f, P);
      await w.setLink(true);
      await w.calm();
      if (again === 1) bothShow(w, 'x', undefined);
      check(shown(w, 'home', 'x')?.rev !== last, 'an older x is back', w);
      await settled(w);
    }
  }
});

test('46 the answer to resume is lost', async (open) => {
  for (const then of ['nothing', 'crash', 'facade', 'middle', 'old']) {
    for (const edits of [false, true]) {
      const { w, h, f } = await apart(open);
      await w.setLink(true);
      await w.calm();
      w.backup(); // 0: before the lost edit
      const last = await put(w, h, 'x');
      await w.calm();
      await w.setLink(false);
      const theirs = await put(w, f, 'y');
      await w.restore(0);
      await w.setLink(true);
      await until(w, 'resume');
      w.backup(); // 1: after `merged`, before the answer
      await w.deliver();
      const { processed } = w.facade.cuts;
      check(w.home.contains(processed), 'resume was not applied', w);
      w.network.queue = []; // the answer is lost
      await w.setLink(false);
      const n = w.network.fullExchanges;
      if (edits) {
        await put(w, f, 'z');
        await put(w, h, 'v');
      }
      if (then === 'crash') await w.crash('home');
      if (then === 'facade') await w.crash('facade');
      if (then === 'middle') await w.restore(1);
      if (then === 'old') await w.restore(0);
      await w.setLink(true);
      await w.calm();
      const more = w.network.fullExchanges - n;
      check(more === (then === 'old' ? 1 : 0), `${then}: ${more} more`, w);
      bothShow(w, 'x', last);
      bothShow(w, 'y', theirs);
      await w.setLink(false);
      await w.setLink(true);
      await w.calm();
      check(w.network.fullExchanges === n + more, 'one more each time', w);
      await settled(w);
    }
  }
});

// Deleted conflicts (7.5) and refused edits

/** What a node still holds of one name. */
const heldRevs = (w: World, role: Role, name: string): Position[] =>
  w.node(role).revisions(idOf(w), name).map(({ rev }) => rev);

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
    const { candidates } = w.node(role).choice(idOf(w), name);
    for (const rev of revs) {
      const held = heldRevs(w, role, name).includes(rev);
      check(held, `${role} has lost ${rev}`, w);
      const shows = candidates.some((one) => one.rev === rev);
      check(!shows, `${rev} is not history at ${role}`, w);
    }
  }
}

function nowhere(w: World, name: string, ...revs: Position[]): void {
  for (const role of ['home', 'facade'] as Role[]) {
    const left = heldRevs(w, role, name).filter((rev) => revs.includes(rev));
    check(left.length === 0, `${role} still holds ${left}`, w);
  }
}

type Conflict = {
  w: World;
  h: Phone;
  f: Phone;
  lost: Position[];
  winner: Position;
};

/** A conflict on `x`: two edits in a row lose against one later edit. The link is off. */
async function conflict(open: Open, loser: Role): Promise<Conflict> {
  const { w, h, f } = await apart(open);
  const [a, b] = loser === 'home' ? [h, f] : [f, h];
  const lost = [await put(w, a, 'x'), await put(w, a, 'x')];
  const winner = await put(w, b, 'x');
  return { w, h, f, lost, winner };
}

/** The Facade's edits reach Home, and nothing of Home reaches the Facade. Then the link is off. */
async function onlyToHome(w: World, isThere: () => boolean): Promise<void> {
  await w.setLink(true);
  await deliverUntil(w, () => {
    w.network.queue = w.network.queue.filter(({ name }) => name !== 'push');
    return isThere();
  });
  await w.setLink(false);
}

test('47 a conflict is deleted after its days, on both nodes', async (open) => {
  for (const loser of ['home', 'facade'] as Role[]) {
    const { w, lost, winner } = await conflict(open, loser);
    await w.setLink(true);
    await syncAll(w);
    const tokens = () =>
      [w.home, w.facade].map((node) =>
        node.look((db) => JSON.stringify(tokenOf(node.store, db, idOf(w))))
      ).join();
    const before = tokens();
    await w.jump(29);
    await w.clear(30);
    await w.calm();
    check(conflicts(w, 'facade', 'x').length === 1, 'too early', w);
    await w.jump(1);
    await w.clear(30);
    await w.calm();
    bothShow(w, 'x', winner);
    isGone(w, 'x', lost.at(-1)!);
    keeps(w, 'x', lost[0]);
    check(tokens() === before, 'a sync token has changed', w);
    const lists = () => w.phones.map(({ fullLists }) => fullLists).join();
    const listed = lists();
    await syncAll(w);
    check(lists() === listed, 'a full list', w);
    await settled(w);
  }
});

test('48 Home without a Facade, then a new one', async (open) => {
  const { w, lost, winner } = await conflict(open, 'facade');
  await w.setLink(true);
  await w.calm();
  await w.unpair();
  await w.clear(0);
  check(shown(w, 'home', 'x')?.rev === winner, 'another version', w);
  check(!heldRevs(w, 'home', 'x').includes(lost[1]), 'Home still has it', w);
  at(w, 1, 'home');
  await w.replaceFacade();
  await w.setLink(true);
  await w.calm();
  isGone(w, 'x', lost.at(-1)!);
  check(w.facade.picture.cleared.get(idOf(w))?.size === 1, 'no mark', w);
  await settled(w);
});

test('49 deleted during an outage', async (open) => {
  const { w, h, lost } = await conflict(open, 'facade');
  await onlyToHome(w, () => conflicts(w, 'home', 'x').length > 0);
  await w.jump(31);
  await w.clear(30);
  check(conflicts(w, 'home', 'x').length === 0, 'still a conflict', w);
  check(shown(w, 'facade', 'x')?.rev === lost[1], 'not shown there', w);
  const later = await put(w, h, 'x');
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', later);
  isGone(w, 'x', lost.at(-1)!);
  await settled(w);
});

test('50 a version of Home that the Facade does not have yet stays', async (open) => {
  const { w, h, f } = await apart(open);
  const old = await put(w, h, 'x');
  const winner = await put(w, f, 'x');
  await onlyToHome(w, () => shown(w, 'home', 'x')?.rev === winner);
  await w.jump(31);
  await w.clear(30);
  check(conflicts(w, 'home', 'x').join() === old, 'deleted too early', w);
  await w.setLink(true);
  await w.calm();
  await w.clear(30);
  await w.calm();
  bothShow(w, 'x', winner);
  isGone(w, 'x', old);
  await settled(w);
});

test('51 the same UID under two names, one of them deleted', async (open) => {
  const { w, h, f } = await apart(open);
  const lost = await put(w, f, 'two', 'same');
  const winner = await put(w, h, 'one', 'same');
  await w.setLink(true);
  await syncAll(w);
  await w.clear(0);
  await w.calm();
  isGone(w, 'two', lost);
  bothShow(w, 'one', winner);
  bothShow(w, 'two', undefined);
  await syncAll(w);
  await settled(w);
});

test('52 a hidden version whose name has another conflict waits', async (open) => {
  const { w, h, f } = await apart(open);
  const other = await put(w, f, 'a', 'other'); // loses the name `a`
  await put(w, h, 'a', 'same'); // hidden behind `b`
  const winner = await put(w, at(w, 2, 'facade'), 'b', 'same');
  await w.setLink(true);
  await w.calm();
  await w.jump(31);
  // Only the hidden one is old enough.
  const { store } = w.home;
  const since = 'UPDATE conflicts SET since = ? WHERE rev = ?';
  await store.write((db) =>
    Promise.resolve(store.commit(() => run(db, since, store.clock(), other)))
  );
  await w.clear(30);
  bothShow(w, 'b', winner);
  bothShow(w, 'a', undefined);
  check(conflicts(w, 'home', 'a').join() === other, 'wrong order', w);
  await w.jump(31);
  await w.clear(30);
  await w.calm();
  bothShow(w, 'a', undefined);
  isGone(w, 'a', other);
  await settled(w);
});

test('53 an edit of the deleted version is on its way', async (open) => {
  for (const later of [true, false]) {
    const { w, h, f, lost, winner } = await conflict(open, 'facade');
    await onlyToHome(w, () => conflicts(w, 'home', 'x').length > 0);
    const edit = await put(w, f, 'x'); // at the Facade, which still shows the loser
    await w.clear(0);
    const last = later ? edit : await put(w, h, 'x');
    await w.setLink(true);
    await w.calm();
    bothShow(w, 'x', last);
    const list = conflicts(w, 'home', 'x').join();
    check(list === (later ? winner : edit), `conflicts: ${list}`, w);
    // The first one is history of the new edit now, so the Facade may have it.
    for (const role of ['home', 'facade'] as Role[]) {
      const has = heldRevs(w, role, 'x').includes(lost[1]);
      check(!has, `${role} still holds ${lost[1]}`, w);
    }
    await settled(w);
  }
});

test('54 a phone still has the ETag of the deleted version', async (open) => {
  for (const role of ['home', 'facade'] as Role[]) {
    const { w, f, lost, winner } = await conflict(open, 'facade');
    await w.setLink(true);
    await w.calm();
    await w.clear(0);
    await w.calm();
    f.at = role;
    check(await put(w, f, 'x') === lost[1], 'the edit was accepted', w);
    await w.calm();
    bothShow(w, 'x', winner);
    check(conflicts(w, role, 'x').length === 0, 'a new conflict', w);
    await settled(w);
  }
});

test('55 Home restored from before the deletion of a conflict', async (open) => {
  for (const then of ['nothing', 'deleted', 'edited']) {
    for (const has of ['both', 'loser', 'neither']) {
      const { w, h, f } = await apart(open);
      if (has === 'neither') w.backup();
      const first = await put(w, h, 'x');
      if (has === 'loser') w.backup();
      const lost = await put(w, h, 'x');
      const winner = await put(w, f, 'x');
      await w.setLink(true);
      await syncAll(w);
      if (has === 'both') w.backup();
      await w.clear(0);
      await w.calm();
      let last: Position | undefined = winner;
      if (then === 'deleted') {
        await erase(w, h, 'x');
        last = undefined;
      } else if (then === 'edited') last = await put(w, h, 'x');
      await w.calm();
      await w.setLink(false);
      await w.restore();
      await w.setLink(true);
      await w.calm();
      bothShow(w, 'x', last);
      isGone(w, 'x', lost);
      keeps(w, 'x', first);
      await settled(w);
    }
  }
});

test('56 restored, and the Facade had not learned of the deletion', async (open) => {
  const { w, lost, winner } = await conflict(open, 'facade');
  await w.setLink(true);
  await syncAll(w);
  w.backup();
  await w.setLink(false);
  await w.clear(0);
  await w.restore();
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', winner);
  for (const role of ['home', 'facade'] as Role[]) {
    check(conflicts(w, role, 'x').join() === lost[1], 'not a conflict', w);
  }
  await w.clear(0);
  await w.calm();
  isGone(w, 'x', lost.at(-1)!);
  await settled(w);
});

test('57 a full exchange that stops at each step, with a deleted conflict', async (open) => {
  for (const fresh of [false, true]) {
    for (const when of ['before', 'during']) {
      for (let steps = 0; steps < 16; steps++) {
        const { w, h, lost, winner } = await conflict(open, 'facade');
        w.backup();
        await w.setLink(true);
        await syncAll(w);
        await put(w, h, 'y');
        await w.calm();
        if (when === 'before') await w.clear(0);
        await w.setLink(false);
        if (fresh) await w.replaceFacade();
        else await w.restore();
        await w.setLink(true);
        for (let i = 0; i < steps; i++) await w.deliver();
        if (when === 'during') await w.clear(0);
        await w.setLink(false);
        await w.setLink(true);
        await w.calm();
        await w.clear(0);
        await w.calm();
        bothShow(w, 'x', winner);
        isGone(w, 'x', lost.at(-1)!);
        await settled(w);
      }
    }
  }
});

test('58 more than 100 edits in a row lose and are deleted', async (open) => {
  for (const loser of ['home', 'facade'] as Role[]) {
    const { w, h, f } = await apart(open);
    const [a, b] = loser === 'home' ? [h, f] : [f, h];
    const lost: Position[] = [];
    for (let i = 0; i < 230; i++) lost.push(await put(w, a, 'x'));
    const winner = await put(w, b, 'x');
    await w.setLink(true);
    await w.calm();
    await w.clear(0);
    await w.calm();
    bothShow(w, 'x', winner);
    isGone(w, 'x', lost.at(-1)!);
    for (const days of [100, 100]) {
      await w.jump(days);
      await w.cleanUp('home');
      await w.cleanUp('facade');
      await w.calm();
      bothShow(w, 'x', winner);
      isGone(w, 'x', lost.at(-1)!);
    }
    nowhere(w, 'x', ...lost);
    await settled(w);
  }
});

test('59 a deleted version under an edit that is rejected', async (open) => {
  const { w, f, lost, winner } = await conflict(open, 'facade');
  await onlyToHome(w, () => conflicts(w, 'home', 'x').length > 0);
  await w.clear(0);
  tick(w);
  w.edit(f, P, 'x');
  await w.sync(f, P, { read: false, invalid: true });
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', winner);
  check(conflicts(w, 'facade', 'x').length === 0, 'a conflict', w);
  // Until the rejection the bad edit replaced the first one there.
  await w.cleanUp('facade');
  isGone(w, 'x', lost.at(-1)!);
  await settled(w);
});

test('60 refused edits change nothing and reach Home', async (open) => {
  const { w, f } = await apart(open);
  const third = at(w, 2, 'facade');
  const shownNow = await put(w, f, 'x');
  const { facade } = w;
  const token = () =>
    facade.look((db) => JSON.stringify(tokenOf(facade.store, db, idOf(w))));
  const before = token();
  for (let i = 0; i < 3; i++) await put(w, third, 'x'); // with the first ETag
  check(facade.picture.refused.size === 3, 'not kept', w);
  check(token() === before, 'the token changed', w);
  check(shown(w, 'facade', 'x')?.rev === shownNow, 'another version', w);
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', shownNow);
  check(w.home.picture.refused.size === 3, 'not at Home', w);
  check(facade.picture.refused.size === 0, 'still at the Facade', w);
  check(conflicts(w, 'home', 'x').length === 0, 'a conflict', w);
  await w.jump(181);
  await w.cleanUp('home');
  check(w.home.picture.refused.size === 0, 'not deleted', w);
  await settled(w);
});

test('61 false marks in a full exchange without a rollback', async (open) => {
  const { w, h, lost, winner } = await conflict(open, 'facade');
  await w.setLink(true);
  await syncAll(w);
  const other = await put(w, h, 'y');
  await w.clear(0);
  await w.calm();
  const n = w.network.fullExchanges;
  await w.exchangeAll();
  await w.calm();
  check(w.network.fullExchanges === n + 1, 'no full exchange', w);
  const sent = w.counts.get('false mark sent') ?? 0;
  const ignored = w.counts.get('false mark ignored and reported') ?? 0;
  check(sent > 0 && ignored === sent, `${ignored} of ${sent} ignored`, w);
  check(w.counts.has('true mark sent with a false list'), 'none known', w);
  check(w.home.home!.status.problem === 'false-marks', 'the admin', w);
  bothShow(w, 'x', winner);
  bothShow(w, 'y', other);
  isGone(w, 'x', lost.at(-1)!);
  await settled(w);
});

test('62 a `resume` request arrives twice, the second after a push', async (open) => {
  const { w, h } = await apart(open);
  await w.replaceFacade();
  await w.setLink(true);
  await until(w, 'resume');
  const again = w.network.queue.find(({ name }) => name === 'resume')!;
  await w.calm();
  const last = await put(w, h, 'x');
  await w.calm();
  const { processed } = w.facade.cuts;
  const n = w.network.fullExchanges;
  w.network.queue.push(again);
  await w.calm();
  check(w.facade.cuts.processed === processed, 'the Facade went back', w);
  await w.setLink(false);
  await w.setLink(true);
  await w.calm();
  check(w.network.fullExchanges === n, 'a needless full exchange', w);
  bothShow(w, 'x', last);
  await settled(w);
});

test('63 a new Facade, then a phone crossing with the link down', async (open) => {
  const { w, h, f } = await apart(open);
  await put(w, f, 'x');
  await w.setLink(true);
  await w.calm();
  await w.replaceFacade();
  await w.calm();
  await w.sync(h, P);
  await w.calm();
  await w.setLink(false);
  // The Facade notices it by the silence after its last long poll.
  for (const ms of [30_000, 35_000]) {
    w.time.advance(ms);
    await w.after();
  }
  at(w, 0, 'facade');
  const { answers } = h;
  await w.sync(h, P);
  check(h.answers === answers + 1, 'the Facade answers 503', w);
  await settled(w);
});

test('64 a forged version over good ones does not shorten the history', async (open) => {
  for (const then of ['nothing', 'restore', 'new Facade']) {
    const { w, h, f, x } = await apart(open);
    await w.setLink(true);
    await put(w, h, 'a');
    const good = await put(w, h, 'x');
    await syncAll(w);
    w.backup();
    await w.forge(f, P, 0); // of `a`, over `x`
    await syncAll(w);
    bothShow(w, 'x', undefined);
    const [forged] = conflicts(w, 'home', 'a');
    await w.jump(1);
    await w.clear(1);
    await w.calm();
    isGone(w, 'a', forged);
    keeps(w, 'x', x, good);
    await w.jump(170);
    await w.calm();
    if (then === 'restore') await w.restore();
    if (then === 'new Facade') await w.replaceFacade();
    await w.calm();
    for (const role of ['home', 'facade'] as Role[]) await w.cleanUp(role);
    await w.calm();
    isGone(w, 'a', forged);
    keeps(w, 'x', x, good);
    // Home shared it again with a new Facade, so it counts from then.
    await w.jump(then === 'nothing' ? 9 : 180);
    await w.calm();
    for (const role of ['home', 'facade'] as Role[]) await w.cleanUp(role);
    await w.calm();
    nowhere(w, 'x', x, good);
    await settled(w);
  }
});

test('65 a deleted conflict, and later edits of it that only the lost Facade had', async (open) => {
  const { w, h, f, x } = await apart(open);
  await w.setLink(true);
  const a = await put(w, h, 'a');
  await syncAll(w);
  await w.forge(f, P, 0); // of `a`, over `x`
  await syncAll(w);
  w.backup();
  await put(w, f, 'a');
  await put(w, f, 'a');
  await w.calm();
  await w.setLink(false);
  await w.restore();
  const [forged] = conflicts(w, 'home', 'a');
  await w.clear(0);
  await w.cleanUp('facade', true); // the first of the two edits goes
  await w.replaceFacade(); // and the second one with the whole Facade
  await w.setLink(true);
  await w.calm();
  // As before the forged one was deleted: `x` is in the history.
  bothShow(w, 'a', a);
  bothShow(w, 'x', undefined);
  isGone(w, 'a', forged);
  keeps(w, 'x', x);
  await settled(w);
});

test('66 an edit of a removed device, with a key that only its record had', async (open) => {
  const { w, f } = await apart(open);
  await w.setLink(true);
  await w.calm();
  w.backup();
  for (const index of [0, 2]) await w.switchAccess(w.phones[index], P);
  await w.replaceKey(P);
  await w.calm();
  await w.setLink(false);
  await w.restore();
  await w.removeDevice(f); // Home cannot open its record any more
  await w.setLink(true);
  await until(w, 'merge');
  await w.setLink(false);
  const y = await put(w, f, 'y'); // the Facade does not know of it yet
  check(shown(w, 'facade', 'y')?.rev === y, 'not accepted', w);
  await w.setLink(true);
  await w.calm();
  // Home keeps what it cannot read, and the admin sees that there is something (9).
  check(w.home.picture.quarantined.has(y), 'it is nowhere', w);
  bothShow(w, 'y', undefined);
  await settled(w);
});

test('67 of a deleted conflict only the mark is left, and it still counts', async (open) => {
  const { w, h, f, x } = await apart(open);
  await w.setLink(true);
  const a = await put(w, h, 'a');
  await syncAll(w);
  w.backup();
  await w.forge(f, P, 2, 0); // of `a`
  await syncAll(w);
  await w.clear(0);
  await w.forge(f, P, 1, 1); // of `x`, over `a`: then `a` is in the history
  await syncAll(w);
  await w.clear(0);
  await w.calm();
  await w.setLink(false);
  await w.restore();
  await w.setLink(true);
  await w.calm(); // Home gets both marks again, but not what they name
  await w.replaceFacade();
  await w.calm();
  bothShow(w, 'a', undefined);
  bothShow(w, 'x', x);
  keeps(w, 'a', a);
  await settled(w);
});

test('68 a conflict deleted in a backup from before an old deletion', async (open) => {
  const { w, h, f, x } = await apart(open);
  await w.setLink(true);
  const a = await put(w, h, 'a');
  await syncAll(w);
  await w.forge(f, P, 0); // of `a`, over `x`
  await syncAll(w);
  w.backup();
  await erase(w, h, 'a'); // and all that it had replaced
  await w.calm();
  await w.jump(181);
  await w.calm();
  // The first one may only ask Home whether there is anything new.
  for (let i = 0; i < 2; i++) {
    await w.cleanUp('facade');
    await w.calm();
  }
  check(!w.facade.picture.held.get(idOf(w))!.has('a'), 'it is still there', w);
  await w.setLink(false);
  await w.restore();
  await w.clear(0);
  await w.setLink(true);
  await w.calm();
  // Nobody can know that `a` was deleted (10.2). But `x` was hidden in the backup too.
  bothShow(w, 'a', a);
  bothShow(w, 'x', undefined);
  keeps(w, 'x', x);
  await settled(w);
});

test('69 a deleted conflict, and a later edit that went with a removed calendar', async (open) => {
  const { w, h, f, x } = await apart(open);
  await w.setLink(true);
  const a = await put(w, h, 'a');
  await syncAll(w);
  await w.forge(f, P, 0); // of `a`, over `x`
  await syncAll(w);
  w.backup();
  await put(w, h, 'a');
  await w.calm();
  await w.removeCollection(P);
  await w.calm();
  await w.setLink(false);
  await w.restore();
  await w.clear(0);
  await w.replaceFacade(); // so nobody knows of the removal, or of the edit
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'a', a);
  bothShow(w, 'x', undefined);
  keeps(w, 'x', x);
  await settled(w);
});

test('70 an unverified edit hides another event, below a newer version', async (open) => {
  const { w, h, f } = await apart(open);
  const other = at(w, 2, 'home');
  await w.setLink(true);
  await put(w, h, 'a');
  await syncAll(w);
  await w.setLink(false);
  await w.forge(f, P, 0); // of `a`, over `x`
  w.edit(f, P, 'a');
  await w.sync(f, P, { read: false, invalid: true }); // so it replaces both
  await w.replaceFacade(); // neither of them is left, only their marks in the ETag
  await w.setLink(true);
  await w.calm();
  await w.setLink(false);
  w.edit(f, P, 'a');
  await w.sync(f, P, { read: false, invalid: true });
  await put(w, other, 'a');
  at(w, 2, 'facade');
  const last = await put(w, other, 'a'); // on a version that is unknown there
  check(shown(w, 'facade', 'a')?.rev === last, 'another version', w);
  // The Facade notices it by the silence after its last long poll.
  for (const ms of [30_000, 35_000]) {
    w.time.advance(ms);
    await w.after();
  }
  await w.sync(other, P);
  check(copyOf(other, 'x') === undefined, 'x is not hidden', w);
  await w.setLink(true);
  await w.calm();
  await w.clear(0);
  await w.calm();
  bothShow(w, 'a', last);
  await settled(w);
});

test('71 Home cleans up what named its next positions, the Facade not yet', async (open) => {
  const { w, h, f } = await apart(open);
  await w.setLink(true);
  await put(w, h, 'a');
  await syncAll(w);
  await w.forge(f, P, 15, 0); // of `x`, and it names what Home writes next
  await syncAll(w);
  await erase(w, f, 'x');
  await w.calm();
  await w.jump(181);
  await w.calm();
  for (let i = 0; i < 2; i++) {
    await w.cleanUp('home');
    await w.calm();
  }
  check(!w.home.picture.held.get(idOf(w))!.has('x'), 'it is still there', w);
  const made = [];
  for (let i = 0; i < 8; i++) made.push(await put(w, h, `new${i}`));
  await w.calm();
  for (const [i, rev] of made.entries()) bothShow(w, `new${i}`, rev);
  await settled(w);
});

test('72 a backup without a deletion, and right after it one with it', async (open) => {
  const { w, f, lost } = await conflict(open, 'facade');
  await w.setLink(true);
  await syncAll(w);
  w.backup(); // 0: without the deletion
  await w.setLink(false);
  await erase(w, f, 'x'); // it knows both versions
  await w.clear(0); // Home has deleted the conflict before it learns of that
  await w.setLink(true);
  await w.calm();
  bothShow(w, 'x', undefined);
  w.backup(); // 1: with the deletion
  await w.setLink(false);
  await w.restore(0);
  await w.restore(1);
  await w.setLink(true);
  await w.calm();
  await w.jump(181);
  await w.calm();
  for (const role of ['home', 'facade', 'facade'] as Role[]) {
    await w.cleanUp(role);
    await w.calm();
  }
  isGone(w, 'x', lost.at(-1)!);
  bothShow(w, 'x', undefined);
  await settled(w);
});

const LIE: Record<Plain['kind'], Plain> = {
  item: {
    kind: 'item',
    name: 'forged',
    contentType: 'text/calendar',
    uid: null,
    body: 'x',
  },
  deleted: { kind: 'deleted', name: 'forged' },
  props: {
    kind: 'props',
    props: {
      displayName: 'forged',
      color: null,
      order: null,
      description: null,
      timezone: null,
      components: ['VEVENT'],
    },
  },
};

type Lie = { plain: Plain; replaces: Mark[] };

/** What a Facade can write that somebody has taken over, so that nothing of the properties is left to show. */
async function lies(w: World, what: string): Promise<Lie[]> {
  const { mark } = w.facade.view(idOf(w)).props!;
  const { seq } = w.facade.look(readNode);
  const next = (by: number) => markOf(`${w.facade.store.run}.${seq + by}`);
  const circle = [
    { plain: LIE.props, replaces: [mark, await next(2)] },
    { plain: LIE.props, replaces: [mark, await next(1)] },
  ];
  if (what === 'two that name each other') return circle;
  const kind = what === 'a deletion' ? 'deleted' : 'item';
  const one = { plain: LIE[kind], replaces: [mark] };
  return what === 'all of it' ? [...circle, one] : [one];
}

/** In the history, shown or not. */
function bothHoldProps(w: World, rev: Position): void {
  for (const node of [w.home, w.facade]) {
    const held = node.revisions(idOf(w), PROPS);
    check(held.some((one) => one.rev === rev), `gone at ${node.role}`, w);
  }
}

/** Both nodes have the calendar, and so does a phone at each of them. */
async function calendarIsThere(w: World, ...phones: Phone[]): Promise<void> {
  const [home, facade] = [w.home, w.facade].map((one) =>
    one.view(idOf(w)).props?.rev
  );
  check(home !== undefined && home === facade, `${home}, ${facade}`, w);
  for (const phone of phones) {
    const { found, listed } = await w.told(phone.at, phone, P);
    const isThere = found === 'there' && listed.includes(P);
    check(isThere, `${phone.at}: ${found}, listed ${listed}`, w);
    await w.sync(phone, P);
    await w.calm(); // It may wait for the other node.
    check(phone.paths.has(P), 'the phone has dropped the calendar', w);
  }
}

for (
  const what of [
    'an event',
    'a deletion',
    'two that name each other',
    'all of it',
  ]
) {
  test(`73 forged: ${what} replaces the properties of a calendar`, async (open) => {
    const { w, h, f, x } = await apart(open);
    await w.setLink(true);
    await syncAll(w);
    const before = w.home.view(idOf(w)).props!.rev;
    await w.forgeAll(f, P, await lies(w, what));
    await w.calm();
    await calendarIsThere(w, h, f);
    const isSame = w.home.view(idOf(w)).props!.rev === before;
    check(isSame || what !== 'an event', 'other properties', w);
    await w.clear(0);
    await w.calm();
    await calendarIsThere(w, h, f);
    await w.jump(181);
    await w.calm();
    for (const role of ['home', 'facade', 'home', 'facade'] as Role[]) {
      await w.cleanUp(role);
      await w.calm();
    }
    await calendarIsThere(w, h, f);
    bothShow(w, 'x', x);
    // Whoever changes the color ends it.
    await w.setProps(h, P);
    await w.calm();
    const made = w.home.view(idOf(w)).props!.rev;
    check(made !== before, 'not changed', w);
    check(w.facade.view(idOf(w)).props!.rev === made, 'not there', w);
    // The old ones have been replaced only now, however old the mark of the forged version is.
    for (const role of ['home', 'facade'] as Role[]) {
      await w.cleanUp(role);
      await w.calm();
    }
    if (isSame) bothHoldProps(w, before);
    await calendarIsThere(w, h, f);
    await settled(w);
  });
}

test('74 a forged event names the winning color, and is deleted as a conflict', async (open) => {
  const { w, h, f } = await apart(open);
  const color = () => w.home.view(idOf(w)).props?.rev;
  const first = color();
  await w.setProps(h, P);
  await w.after();
  const atHome = color();
  tick(w);
  await w.setProps(f, P);
  await w.after();
  const later = w.facade.view(idOf(w)).props!.rev;
  await w.forge(f, P, 1, 0);
  await onlyToHome(w, () => conflicts(w, 'home', 'x').length > 0);
  check(color() === later && atHome !== first, 'another one wins', w);
  // The color of Home is not at the Facade yet, so only the forged event goes.
  await w.clear(0);
  check(color() === atHome, 'not what was accepted', w);
  await w.setLink(true);
  await w.calm();
  await calendarIsThere(w, h, f);
  check(color() === atHome, 'it has changed once more', w);
  await settled(w);
});

test('75 a backup from before an old deletion, and then one from after it', async (open) => {
  const { w, h } = await apart(open);
  await w.setLink(true);
  await syncAll(w);
  w.backup(); // 0: before the deletion
  await erase(w, h, 'x');
  await w.calm();
  await w.jump(181);
  await w.calm();
  for (const role of ['home', 'facade', 'facade'] as Role[]) {
    await w.cleanUp(role);
    await w.calm();
  }
  w.backup(); // 1: long after it, so nothing is left of either
  await w.restore(0);
  await w.calm(); // `x` is back, which nobody can know (10.2)
  await w.restore(1);
  await w.calm(); // and now it comes from the Facade
  await settled(w);
});

test('76 an event is hidden by a mark, and phones have seen it before', async (open) => {
  const { w, h, f } = await apart(open);
  await w.setLink(true);
  await put(w, h, 'a');
  await syncAll(w); // every phone has seen it
  w.backup();
  await w.forge(f, P, 1, 1); // of `x`, over `a`
  await w.calm();
  await w.clear(0);
  await w.calm();
  await w.setLink(false);
  await w.restore();
  await w.setLink(true);
  await w.calm(); // Home gets the mark again, but not the forged version
  await w.replaceFacade();
  await w.calm();
  bothShow(w, 'a', undefined);
  await settled(w);
});

test('77 a longer calendar is read in one go, also without a Facade', async (open) => {
  const { w, h } = await apart(open);
  await w.setLink(true);
  await w.calm();
  await w.unpair();
  for (let i = 0; i < 20; i++) await put(w, h, `n${i}`);
  h.paths.clear(); // so it asks for everything
  const { answers } = h;
  await w.sync(h, P);
  check(h.answers === answers + 1 && h.wait === null, 'still reading', w);
});

test('78 properties stay in the history after newer ones, however old a mark that names them is', async (open) => {
  const { w, h, f } = await apart(open);
  await w.setLink(true);
  await syncAll(w);
  const before = w.home.view(idOf(w)).props!.rev;
  await w.forge(f, P, 1, 0);
  await w.calm();
  check(conflicts(w, 'home', 'x').length > 0, 'no conflict', w);
  await w.clear(0);
  await w.calm();
  await w.jump(181);
  await w.calm();
  await w.setProps(h, P);
  await w.calm();
  check(w.home.view(idOf(w)).props!.rev !== before, 'not changed', w);
  const cleanUp = async () => {
    for (const role of ['home', 'facade'] as Role[]) {
      await w.cleanUp(role);
      await w.calm();
    }
  };
  await cleanUp();
  bothHoldProps(w, before);
  await w.jump(181);
  await w.calm();
  await cleanUp();
  const left = w.home.revisions(idOf(w), PROPS).map(({ rev }) => rev);
  check(left.length === 1 && left[0] !== before, `still ${left}`, w);
  await settled(w);
});
