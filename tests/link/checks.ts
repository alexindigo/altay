// The first seven checks of section 13 of the Home-Facade API, moved from the model; check 8 is in `cleared.ts`. Checks 3, 4 and 6 also run during
// a run (6 in World, because it is about the answer to one write). Every exception is proved for the edit
// concerned, from its own history.
import type { Id, Position } from '#altay/contract/ids.ts';
import type { Role } from '#altay/store/log.ts';
import { USE_STEP_MS } from '#altay/store/last-use.ts';
import { covers, tokenOf } from '#altay/store/token.ts';
import { lastSeen } from '../store/setup.ts';
import { endedByClearing } from './cleared.ts';
import type { Picture, SimNode } from './node.ts';
import {
  type Copy,
  DAY,
  KEEP,
  type Phone,
  type PhonePath,
  revOf,
  type Truth,
  type World,
} from './world.ts';

/** Is `r` an older version of something that `s` was built on? */
export function isOlder(w: World, r: Position, s: Position): boolean {
  return r !== s && w.truth.get(s)!.knew.has(r);
}

/** Lost or failing verification: no node can show it any more. */
const gone = (t: Truth) => t.lost !== null || t.invalid;

/**
 * Exception "deletions older than 180 days in a restored backup": a backup without this deletion was put
 * back, and the Facade had already removed the deletion because of its age, so nobody could tell Home.
 */
function expiredAroundRestore(w: World, t: Truth): boolean {
  const proves = (d: Truth) =>
    d.kind === 'deleted' && d.missing !== null && d.cleaned;
  if (proves(t)) return true;
  // An edit that such a deletion replaced.
  return [...w.truth.values()].some((d) => proves(d) && d.knew.has(t.rev));
}

/** Check 4, for one listing given to a phone that sends tokens. */
export function judgeListing(
  w: World,
  phone: Phone,
  p: PhonePath,
  node: SimNode,
  { id, before }: { id: Id; before: ReadonlyMap<string, Copy> },
): void {
  const hidden = new Set(node.view(id).hidden.map(({ name }) => name));
  for (const [name, seen] of p.seen) {
    const etag = p.items.get(name)?.etag;
    const r = etag ? revOf(etag) : null;
    for (const [s, how] of seen) {
      const t = w.truth.get(s)!;
      if (r ? !isOlder(w, r, s) : t.kind === 'deleted') continue;
      if (!r) {
        const old = before.get(name)?.etag;
        if (!old || revOf(old) !== s || hidden.has(name)) continue;
        if (!gone(t) && absenceExplained(w, node, id, name, s)) continue;
      }
      seen.delete(s); // reported once
      if (t.id !== id && w.given.has(t.id)) {
        w.count('phone had seen: edit in a removed collection');
        continue;
      }
      if (gone(t)) {
        w.count(`phone had seen: ${t.lost ?? 'failed verification'}`);
        continue;
      }
      if (expiredAroundRestore(w, t)) {
        w.count('deletion older than 180 days in a restored backup');
        continue;
      }
      if (!r && endedByClearing(w, node, t)) {
        w.count('phone had seen: a deleted conflict');
        continue;
      }
      if (
        node.role === 'facade' && t.node === 'home' && t.wasLost &&
        !node.peerTableContains(s)
      ) { // the Home that the Facade last spoke to did not have it
        w.count('phone had seen: lost, came back with a later backup');
        continue;
      }
      if (!r && hiddenByInvalid(w, node, id, name, s)) {
        w.count('phone had seen: hidden by an edit that failed verification');
        continue;
      }
      if (how === 'write' && t.node !== node.role) {
        w.count('own write, other node, before the next refresh (11.4)');
        continue;
      }
      if (
        how === 'write' && node.role === 'home' && t.missing !== null &&
        !node.revisions(id, name).some(({ rev }) => rev === s)
      ) {
        w.count('own write, Home restored, not yet sent back (11.4)');
        continue;
      }
      w.fail(
        `4-${reason(w, node, id, name, t, how)}`,
        `phone${phone.index} at ${node.role} is shown ${r ?? 'nothing'} ` +
          `for ${id}/${name} after ${s}`,
      );
    }
  }
}

/** An unverified edit under another name replaces it here, until `rejected`. */
function hiddenByInvalid(
  w: World,
  node: SimNode,
  id: Id,
  name: string,
  s: Position,
): boolean {
  const { mark } = w.truth.get(s)!;
  // Also when something newer is shown instead of that edit.
  return [...node.picture.held.get(id)?.values() ?? []].flat()
    .some((one) =>
      w.truth.get(one.rev)!.invalid && one.name !== name &&
      one.replaces.includes(mark)
    );
}

function absenceExplained(
  w: World,
  node: SimNode,
  id: Id,
  name: string,
  s: Position,
): boolean {
  for (const { kind, rev } of node.choice(id, name).candidates) {
    if (kind === 'deleted' && !isOlder(w, rev, s)) return true;
  }
  // A deleted conflict is not lost where its mark is.
  const isMarked = (t: Truth) =>
    node.picture.cleared.get(id)?.has(t.rev) ?? false;
  // Deleted, or continued under another name (7.1 rename, 7.3).
  return [...w.truth.values()].some((t) =>
    (t.kind === 'deleted' || t.name !== name) && (!gone(t) || isMarked(t)) &&
    t.knew.has(s)
  );
}

/** After every commit: apps drop a calendar without properties, with all that is in it. Only the admin may do that. */
export function checkPropsStay(
  w: World,
  node: SimNode,
  before: Picture,
): void {
  for (const id of before.held.keys()) {
    if (node.picture.removedCollections.has(id)) continue;
    if (node.view(id, before).props === null) continue;
    if (node.view(id).props !== null) continue;
    w.fail('4-props', `${id} has no properties any more at ${node.role}`);
  }
}

/** What an app may use has properties, from the first moment on: they come before the record of the device (8.3). */
export function checkKeyrings(w: World): void {
  for (const node of [w.home, w.facade]) {
    const { devices, removedCollections } = node.picture;
    for (const device of devices.keys()) {
      for (const id of node.accessOf(device).values()) {
        if (removedCollections.has(id) || node.view(id).props !== null) {
          continue;
        }
        w.fail('4-keyring', `${device} at ${node.role} has ${id} without any`);
      }
    }
  }
}

/** Splits check 4 by cause, so that one cause does not hide another. */
function reason(
  w: World,
  node: SimNode,
  id: Id,
  name: string,
  s: Truth,
  how: 'listing' | 'write',
): string {
  if (how === 'write') return 'own-write-same-node';
  const { candidates } = node.choice(id, name);
  const base = [...s.knew].map((rev) => w.truth.get(rev)!);
  const why = base.some((t) => t.lost !== null)
    ? '-after-loss'
    : base.some((t) => t.invalid)
    ? '-after-rejection'
    : '';
  if (candidates.some(({ rev }) => rev === s.rev)) {
    return (s.kind === 'deleted' ? 'deletion-loses' : 'edit-loses') + why;
  }
  return 'older' + why;
}

const ROLES: Role[] = ['home', 'facade'];

/** Check 3, after every step. */
export function checkRemovedDevices(w: World): void {
  for (const device of w.facade.picture.devices.keys()) w.had.add(device);
  for (const device of w.removedDevices) {
    for (const role of ROLES) {
      const has = w.node(role).picture.devices.has(device);
      if (has && w.known[role].has(device)) {
        w.fail('3', `${device} has access again at ${role}`);
      }
      if (!has && (role === 'home' || w.had.has(device))) {
        w.known[role].add(device);
      }
    }
  }
}

const SAME = ['exists', 'visible', 'hidden', 'conflicts', 'cleared'] as const;

const sorted = (list: Iterable<string>) => [...list].sort().join(' ');

/** What apps and the web UI can see of one collection. */
function describeCollection(node: SimNode, id: Id) {
  const view = node.view(id);
  const names = [...node.picture.held.get(id)?.keys() ?? []];
  const text = (list: Iterable<{ name: string; rev: Position }>) =>
    sorted([...list].map(({ name, rev }) => `${name}=${rev}`));
  return {
    exists: view.props?.rev ?? 'none',
    visible: text(view.visible.values()),
    hidden: text(view.hidden),
    conflicts: text(names.flatMap((name) => node.choice(id, name).conflicts)),
    cleared: sorted(node.picture.cleared.get(id)?.keys() ?? []),
    // What the store remembers must be what the rules say.
    chosen: text(names.flatMap((name) => {
      const { shown } = node.choice(id, name);
      return shown === null ? [] : [shown];
    })),
    remembered: text(
      names.flatMap((name) =>
        node.revisions(id, name).filter(({ rev }) =>
          node.picture.shown.has(rev)
        )
      ),
    ),
  };
}

/**
 * At rest each node has processed the whole log of the other, so the link needs no full exchange when it returns, and
 * no token of one is ahead of the other.
 */
function checkCuts(w: World): void {
  for (const [node, peer] of [[w.home, w.facade], [w.facade, w.home]]) {
    const { processed } = peer.cuts;
    if (processed !== node.head) {
      w.fail('1-cut', `${peer.role} is at ${processed}, not ${node.head}`);
    }
    for (const id of node.picture.held.keys()) {
      const token = node.look((db) => tokenOf(node.store, db, id));
      if (peer.look((db) => covers(peer.store, db, token))) continue;
      const { home, facade } = token;
      w.fail('1-token', `${node.role} gives ${id} ${home} ${facade}`);
    }
  }
}

export function checkSameState(w: World): void {
  const [home, facade] = [w.home, w.facade];
  for (const node of [home, facade]) {
    for (const device of node.picture.devices.keys()) {
      const removed = [...node.accessOf(device).values()]
        .some((id) => node.picture.removedCollections.has(id));
      if (removed) {
        w.fail('1-removed', `${device} has a removed calendar at ${node.role}`);
      }
    }
  }
  const ids = [...home.picture.held.keys(), ...facade.picture.held.keys()];
  for (const id of new Set(ids)) {
    const h = describeCollection(home, id);
    const f = describeCollection(facade, id);
    for (const what of SAME) {
      if (h[what] === f[what]) continue;
      w.fail(`1-${what}`, `${id}: Home [${h[what]}], Facade [${f[what]}]`);
    }
    for (const one of [h, f]) {
      if (one.chosen === one.remembered) continue;
      w.fail('0-choice', `${id}: [${one.chosen}], not [${one.remembered}]`);
    }
  }
  const devices = (node: SimNode) =>
    sorted(
      [...node.picture.devices.keys()].map((device) => {
        const access = [...node.accessOf(device)]
          .map(([path, id]) => `${path}:${id}`);
        return `${device}{${sorted(access)}}`;
      }),
    );
  if (devices(home) !== devices(facade)) {
    w.fail('1-devices', `Home ${devices(home)}, Facade ${devices(facade)}`);
  }
}

/** Neither Home nor the record of a device that both nodes know has this key. */
export function isKeyLost(w: World, id: Id, key: Id): boolean {
  const { devices, roots } = w.home.picture;
  if (roots.get(id)?.includes(key)) return false;
  // A record that is not read yet is new, so it came from Home, which has all of its keys.
  return ![...w.facade.picture.devices.keys()].some((device) =>
    devices.has(device) &&
    w.facade.keyringOf(device)?.collections.some((entry) =>
      entry.id === id && entry.seals.some((seal) => seal.key === key)
    )
  );
}

/** Check 2. Home is used, because the web UI with the history is there. */
function checkAcknowledged(w: World): void {
  const { held: all, paths, removedCollections, quarantined, archived } =
    w.home.picture;
  /** It was not lost then, also if its node was lost later. */
  const isCleared = (t: Truth) =>
    w.home.picture.cleared.get(t.id)?.has(t.rev) ?? false;
  const reachable = new Set(paths.values());
  const held = new Set<Position>();
  const shown = new Set<Position>();
  const listed = new Set<Position>();
  for (const [id, names] of all) {
    for (const [name, list] of names) {
      for (const { rev } of list) held.add(rev);
      const choice = w.home.choice(id, name);
      if (choice.shown?.kind === 'item') shown.add(choice.shown.rev);
      for (const { rev } of choice.candidates) listed.add(rev);
    }
  }
  const replaced = new Set<Position>();
  for (const t of w.truth.values()) {
    if (!gone(t) || isCleared(t)) {
      for (const rev of t.knew) replaced.add(rev);
    }
  }
  for (const t of w.truth.values()) {
    if (!t.acked) continue;
    if (t.lost && !isCleared(t)) w.count(`edit lost: ${t.lost}`);
    else if (w.given.has(t.id) && removedCollections.has(t.id)) {
      const why = w.given.get(t.id)!;
      if (why === 'root was recoverable') {
        w.fail('2-root', `${t.id} was given up, but a device record had it`);
      } else {
        w.count(`edit in a collection: ${why}`);
        // Edits that arrive later go to the history (9).
        const kept = archived.has(t.rev) || quarantined.has(t.rev);
        const isOver = replaced.has(t.rev) || t.cleared !== null;
        if (t.atHome && !kept && !isOver && isYoung(w, t)) {
          w.fail('2-archive', `${t.rev} of a removed collection is nowhere`);
        }
      }
    } else if (isCleared(t)) w.count('edit deleted as a conflict');
    else if (t.invalid) w.count('edit that failed verification');
    else if (quarantined.has(t.rev) && !held.has(t.rev)) {
      if (!isKeyLost(w, t.id, quarantined.get(t.rev)!)) {
        w.fail('2-rejected-valid', `${t.rev} is good, but Home rejected it`);
      } else w.count('edit sealed with a key that no known device had');
    } else if (t.kind === 'deleted' && !replaced.has(t.rev)) {
      checkDeletion(w, t, held, shown);
    } else if (replaced.has(t.rev)) continue;
    else if (!held.has(t.rev)) {
      w.fail(
        isYoung(w, t) ? '2-lost' : '2-lost-from-history',
        `${t.rev} (${t.id}/${t.name}) is nowhere`,
      );
    } else if (!reachable.has(t.id)) {
      w.fail('2-unreachable', `${t.rev} is in ${t.id}, which has no path`);
    } else if (!listed.has(t.rev)) {
      w.count('edit only in history, replaced by one that did not know it');
    }
  }
}

/** Amendment 14: every edit that was kept is on Home, for the web pages. */
function checkRefused(w: World): void {
  const { refused, quarantined, removedCollections } = w.home.picture;
  for (const { rev, id, invalid, lost } of w.refused.values()) {
    if (lost !== null) w.count(`refused edit lost: ${lost}`);
    else if (removedCollections.has(id)) {
      w.count('refused edit in a removed collection');
      if (refused.has(rev)) w.fail('8-removed', `${rev} is still there`);
    } else if (invalid && quarantined.has(rev)) {
      w.count('refused edit that failed verification');
    } else if (refused.has(rev) && !invalid) w.count('refused edit kept');
    else w.fail('8-refused', `${rev} is not at Home, or not as it should`);
  }
  if (w.paired && w.facade.picture.refused.size > 0) {
    w.fail('8-confirmed', 'the Facade keeps what Home has');
  }
  for (const { rev } of w.refused.values()) {
    if (w.truth.has(rev)) w.fail('8-version', `${rev} became a version`);
  }
}

const isYoung = (w: World, t: Truth) => w.clock - t.written < KEEP - 2 * DAY;

/** An acknowledged deletion that no later edit replaced on purpose. */
function checkDeletion(
  w: World,
  t: Truth,
  held: ReadonlySet<Position>,
  shown: ReadonlySet<Position>,
): void {
  const back = [...shown].filter((rev) => isOlder(w, rev, t.rev));
  if (back.length > 0) {
    if (expiredAroundRestore(w, t)) {
      w.count('deletion older than 180 days in a restored backup');
    } else {
      w.fail(
        held.has(t.rev) ? '2-deletion-undone' : '2-reappeared',
        `${back.join(' ')} is back after ${t.rev}`,
      );
    }
  } else if (!held.has(t.rev) && isYoung(w, t)) {
    w.fail('2-deletion', `${t.rev} is gone too early`);
  }
}

/** After two syncs every phone has what its node shows. */
function checkPhones(w: World): void {
  for (const phone of w.phones) {
    const node = w.node(phone.at);
    for (const [path, p] of phone.paths) {
      const id = node.access(phone.device, path);
      if (typeof id === 'number' || id === 'not in keyring') continue;
      const shows = sorted(
        [...node.view(id).visible.values()]
          .map(({ name, rev }) => `${name}=${rev}`),
      );
      const has = sorted(
        [...p.items].map(([name, { etag }]) => `${name}=${revOf(etag!)}`),
      );
      if (shows === has) continue;
      w.fail(
        '1-phone',
        `phone${phone.index} ${path} has [${has}], ${phone.at} shows [${shows}]`,
      );
    }
  }
}

/** Check 7: the last access change of the admin that a node still knows. */
function checkAccess(w: World): void {
  const last = new Map<string, { gives: boolean; listed: boolean }>();
  for (const g of w.grants) {
    const survived = w.home.contains(g.at) || w.includedAtHome(g) ||
      w.paired && (g.reached || w.facade.peerProcessed(g.at));
    if (survived) last.set(`${g.device} ${g.id}`, g);
    else w.count('access change lost with a restored Home');
  }
  for (const [key, { gives, listed }] of last) {
    const [device, id] = key.split(' ');
    const { devices, removedCollections } = w.home.picture;
    if (!devices.has(device) || removedCollections.has(id)) continue;
    const has = [...w.home.accessOf(device).values()].includes(id);
    if (gives && !has) {
      if (listed) w.count('access not given, but listed (10.1, case 4)');
      else w.fail('7-lost', `${device} lost ${id}, given by the admin`);
    } else if (!gives && has) {
      w.fail('7-back', `${device} has ${id}, taken by the admin`);
    }
  }
}

export function checkSettled(w: World): void {
  if (w.paired) {
    checkSameState(w);
    checkCuts(w);
  }
  checkAcknowledged(w);
  checkRefused(w);
  checkPhones(w);
  checkAccess(w);
  for (const device of w.removedDevices) {
    for (const node of w.paired ? [w.home, w.facade] : [w.home]) {
      if (node.picture.devices.has(device)) {
        w.fail('3', `${device} still has access at ${node.role}`);
      }
    }
  }
}

/**
 * Beside the rules: once Home has been there, it knows of each device that was used at this Facade, and since when it is
 * in use. It never says so of a device that nobody has used.
 */
export function checkUses(w: World): void {
  const uses = w.paired ? w.facade.store.usesHere.since(0).uses : [];
  const difference = w.facade.clock() - w.home.clock();
  for (const device of w.home.picture.devices.keys()) {
    const { known, onDisk } = lastSeen(w.home, { record: { device } })!;
    if (known !== null && !w.used.has(device)) {
      w.fail('u-unused', `${device} was never used`);
    }
    if (known !== null && onDisk === null) {
      w.fail('u-disk', `the first use of ${device} is only in memory`);
    }
    const use = uses.find((one) => one.device === device);
    if (use === undefined) continue;
    w.count('use at the Facade known at Home');
    // To the minute.
    if (known === null || known < use.time - difference - USE_STEP_MS) {
      w.fail('u-unknown', `Home does not know that ${device} was used away`);
    }
  }
}
