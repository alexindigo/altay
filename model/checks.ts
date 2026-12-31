// The seven checks of section 13 of version 1. Checks 3, 4 and 6 also run during
// a run (6 in World.checkShown, because it is about the answer to one write).
// Check 8 is about cleared conflicts (7.5).
// Every exception is proved for the edit concerned, from its own history.

import type { Position } from './choose.ts';
import {
  DAY,
  KEEP,
  type Node,
  type Role,
  runsContain,
  type Token,
} from './node.ts';
import { choose, chooseProps, type Revision, view } from './choose.ts';
import type { Listing, Phone, PhonePath, Truth, World } from './world.ts';

/** Is `r` an older version of something that `s` was built on? */
export function isOlder(w: World, r: Position, s: Position): boolean {
  return r !== s && w.truth.get(s)!.knew.has(r);
}

/** Lost or failing verification: no node can show it any more. */
function gone(t: Truth): boolean {
  return t.lost !== null || t.invalid;
}

/**
 * Exception "deletions older than 180 days in a restored backup": a backup
 * without this deletion was put back, and the Facade had already removed the
 * deletion because of its age, so nobody could tell Home.
 */
function expiredAroundRestore(w: World, t: Truth): boolean {
  const proves = (d: Truth) =>
    d.kind === 'deleted' && d.missing !== null && d.cleaned &&
    w.clock - d.written >= KEEP;
  if (proves(t)) return true;
  // An edit that such a deletion replaced.
  for (const d of w.truth.values()) {
    if (proves(d) && d.knew.has(t.rev)) return true;
  }
  return false;
}

/**
 * After every step: apps drop a calendar without properties, with all that is
 * in it. Only the admin may do that (6, 7.2).
 */
export function checkPropsStay(w: World): void {
  for (const node of [w.home, w.facade]) {
    const had = w.hadProps.get(node.s) ?? new Set<string>();
    w.hadProps.set(node.s, had);
    for (const id of node.s.held.keys()) {
      if (node.view(id).props) had.add(id);
      else if (had.has(id)) {
        w.fail('4-props', `${id} has no properties any more at ${node.role}`);
      }
    }
  }
}

/** Check 4, for one listing given to a phone that sends tokens. */
export function judgeListing(
  w: World,
  phone: Phone,
  p: PhonePath,
  node: Node,
  { id, before }: Listing,
): void {
  const visible = node.view(id).visible;
  const hidden = new Set(node.view(id).hidden.map((r) => r.name));
  for (const [name, seen] of p.seen) {
    const r = visible.get(name);
    for (const [s, how] of seen) {
      const t = w.truth.get(s)!;
      if (r ? !isOlder(w, r.rev, s) : t.kind === 'deleted') continue;
      if (!r) {
        if (before.get(name)?.etag !== s || hidden.has(name)) continue;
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
        w.count('phone had seen: a cleared version');
        continue;
      }
      if (
        node.role === 'facade' && t.node === 'home' && t.wasLost &&
        !runsContain(node.s.peerTable, s)
      ) { // the Home that the Facade last spoke to did not have it
        w.count('phone had seen: lost, came back with a later backup');
        continue;
      }
      if (!r && hiddenByInvalid(node, id, name, s)) {
        w.count('phone had seen: hidden by an edit that failed verification');
        continue;
      }
      if (how === 'write' && t.node !== node.role) {
        w.count('own write, other node, before the next refresh (11.4)');
        continue;
      }
      if (
        how === 'write' && node.role === 'home' && t.missing !== null &&
        !node.revisions(id, name).some((h) => h.rev === s)
      ) {
        w.count('own write, Home restored, not yet sent back (11.4)');
        continue;
      }
      w.fail(
        `4-${reason(w, node, id, name, t, how)}`,
        `phone${phone.index} at ${node.role} is shown ${r?.rev ?? 'nothing'} ` +
          `for ${id}/${name} after ${s}`,
      );
    }
  }
}

/** An unverified edit under another name replaces it here, until `rejected`. */
function hiddenByInvalid(
  node: Node,
  id: string,
  name: string,
  s: Position,
): boolean {
  // Also when something newer is shown instead of that edit.
  return [...node.s.held.get(id)?.values() ?? []].flat()
    .some((r) => r.invalid && r.name !== name && r.replaces.includes(s));
}

function absenceExplained(
  w: World,
  node: Node,
  id: string,
  name: string,
  s: Position,
): boolean {
  for (const c of node.choice(id, name).candidates) {
    if (c.kind === 'deleted' && !isOlder(w, c.rev, s)) return true;
  }
  for (const t of w.truth.values()) {
    // Deleted, or continued under another name (7.1 rename, 7.3).
    const ends = t.kind === 'deleted' || t.name !== name;
    // A cleared one is not lost where its mark is.
    const counts = !gone(t) || node.s.cleared.get(id)?.has(t.rev);
    if (ends && counts && t.knew.has(s)) return true;
  }
  return false;
}

/** Splits check 4 by cause, so that one cause does not hide another. */
function reason(
  w: World,
  node: Node,
  id: string,
  name: string,
  s: Truth,
  how: 'listing' | 'write',
): string {
  if (how === 'write') return 'own-write-same-node';
  const { candidates } = node.choice(id, name);
  const loses = candidates.some((c) => c.rev === s.rev);
  const base = [...s.knew].map((p) => w.truth.get(p)!);
  const why = base.some((t) => t.lost !== null)
    ? '-after-loss'
    : base.some((t) => t.invalid)
    ? '-after-rejection'
    : '';
  if (loses) {
    return (s.kind === 'deleted' ? 'deletion-loses' : 'edit-loses') + why;
  }
  return 'older' + why;
}

/** Check 3, after every step. */
export function checkRemovedDevices(w: World): void {
  for (const d of w.facade.s.devices.keys()) w.had.add(d);
  for (const device of w.removedDevices) {
    for (const role of ['home', 'facade'] as Role[]) {
      const has = w.node(role).s.devices.has(device);
      if (has && w.known[role].has(device)) {
        w.fail('3', `${device} has access again at ${role}`);
      }
      if (!has && (role === 'home' || w.had.has(device))) {
        w.known[role].add(device);
      }
    }
  }
}

function sorted(list: Iterable<string>): string {
  return [...list].sort().join(' ');
}

/** What apps and the web UI can see of one collection. */
function describeCollection(node: Node, id: string) {
  const v = node.view(id);
  const conflicts: string[] = [];
  for (const name of node.s.held.get(id)?.keys() ?? []) {
    for (const c of node.choice(id, name).conflicts) {
      conflicts.push(`${name}=${c.rev}`);
    }
  }
  return {
    exists: v.props?.rev ?? 'none',
    visible: sorted([...v.visible.values()].map((r) => `${r.name}=${r.rev}`)),
    hidden: sorted(v.hidden.map((r) => `${r.name}=${r.rev}`)),
    conflicts: sorted(conflicts),
    cleared: sorted(node.s.cleared.get(id)?.keys() ?? []),
  };
}

function checkSameState(w: World): void {
  const ids = new Set([...w.home.s.held.keys(), ...w.facade.s.held.keys()]);
  for (const id of ids) {
    const h = describeCollection(w.home, id);
    const f = describeCollection(w.facade, id);
    for (
      const what of [
        'exists',
        'visible',
        'hidden',
        'conflicts',
        'cleared',
      ] as const
    ) {
      if (h[what] === f[what]) continue;
      w.fail(`1-${what}`, `${id}: Home [${h[what]}], Facade [${f[what]}]`);
    }
  }
  const devices = (node: Node) =>
    sorted(
      [...node.s.devices.values()].map((d) =>
        `${d.device}{${
          sorted(Object.entries(d.access).map(([p, id]) => `${p}:${id}`))
        }}`
      ),
    );
  const h = devices(w.home);
  const f = devices(w.facade);
  if (h !== f) w.fail('1-devices', `Home ${h}, Facade ${f}`);
}

/**
 * At rest each node has processed the whole log of the other, so the link needs
 * no full exchange when it returns, and no token of one is ahead of the other.
 */
function checkCuts(w: World): void {
  for (const node of [w.home, w.facade]) {
    const peer = w.node(node.peer);
    if (peer.s.processed !== node.s.head) {
      w.fail(
        '1-cut',
        `${node.peer} is at ${peer.s.processed}, not ${node.s.head}`,
      );
    }
    for (const id of node.s.held.keys()) {
      const { home, facade } = node.token(id);
      if (!peer.covers(node.token(id))) {
        w.fail(
          '1-token',
          `${node.role} gives ${id} ${home} ${facade}, ahead of its peer`,
        );
      }
    }
  }
}

/** Check 2. Home is used, because the web UI with the history is there. */
function checkAcknowledged(w: World): void {
  const s = w.home.s;
  const reachable = new Set(s.paths.values());
  const held = new Set<Position>();
  const shown = new Set<Position>();
  const listed = new Set<Position>();
  for (const [id, names] of s.held) {
    for (const [name, list] of names) {
      for (const r of list) held.add(r.rev);
      const c = w.home.choice(id, name);
      if (c.shown?.kind === 'item') shown.add(c.shown.rev);
      for (const r of [...c.candidates, ...c.conflicts]) listed.add(r.rev);
    }
  }
  const replaced = new Set<Position>();
  // A cleared version was not lost, also if its node was lost later.
  const isCleared = (t: Truth) => s.cleared.get(t.id)?.has(t.rev) ?? false;
  for (const t of w.truth.values()) {
    if (!gone(t) || isCleared(t)) { for (const p of t.knew) replaced.add(p); }
  }
  for (const t of w.truth.values()) {
    if (!t.acked) continue;
    if (t.lost && !isCleared(t)) {
      w.count(`edit lost: ${t.lost}`);
    } else if (w.given.has(t.id) && s.removedCollections.has(t.id)) {
      const why = w.given.get(t.id)!;
      if (why === 'root was recoverable') {
        w.fail('2-root', `${t.id} was given up, but a device record had it`);
      } else w.count(`edit in a collection: ${why}`);
    } else if (
      isCleared(t) ||
      t.cleared && [50, 51].includes(w.mutation) && !held.has(t.rev)
    ) {
      if (!t.cleared) w.fail('8-never', `${t.rev} was never a conflict`);
      w.count('edit cleared as a conflict');
    } else if (t.invalid) {
      w.count('edit that failed verification');
    } else if (s.quarantine.has(t.rev) && !held.has(t.rev)) {
      const { key } = s.quarantine.get(t.rev)!;
      const known = [...w.facade.s.devices.values()].some((d) =>
        s.devices.has(d.device) && d.seals[t.id]?.includes(key)
      );
      if (known || s.roots.get(t.id)?.seals.includes(key)) {
        w.fail('2-rejected-valid', `${t.rev} is good, but Home rejected it`);
      } else w.count('edit sealed with a key that no known device had');
    } else if (t.kind === 'deleted' && !replaced.has(t.rev)) {
      checkDeletion(w, t, held, shown);
    } else if (replaced.has(t.rev)) {
      continue;
    } else if (!held.has(t.rev)) {
      const alone = w.clock - t.written < KEEP - 2 * DAY;
      w.fail(
        alone ? '2-lost' : '2-lost-from-history',
        `${t.rev} (${t.id}/${t.name}) is nowhere`,
      );
    } else if (!reachable.has(t.id)) {
      w.fail('2-unreachable', `${t.rev} is in ${t.id}, which has no path`);
    } else if (!listed.has(t.rev)) {
      w.count('edit only in history, replaced by one that did not know it');
    }
  }
}

/** An acknowledged deletion that no later edit replaced on purpose. */
function checkDeletion(
  w: World,
  t: Truth,
  held: ReadonlySet<Position>,
  shown: ReadonlySet<Position>,
): void {
  const back = [...shown].filter((r) => isOlder(w, r, t.rev));
  if (back.length > 0) {
    if (expiredAroundRestore(w, t)) {
      w.count('deletion older than 180 days in a restored backup');
    } else {
      w.fail(
        held.has(t.rev) ? '2-deletion-undone' : '2-reappeared',
        `${back.join(' ')} is back after ${t.rev}`,
      );
    }
  } else if (!held.has(t.rev) && w.clock - t.written < KEEP - 2 * DAY) {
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
      const { visible } = node.view(id);
      const shows = sorted(
        [...visible.values()].map((r) => `${r.name}=${r.rev}`),
      );
      const has = sorted([...p.items].map(([n, c]) => `${n}=${c.etag}`));
      if (shows !== has) {
        w.fail(
          '1-phone',
          `phone${phone.index} ${path} has [${has}], ` +
            `${phone.at} shows [${shows}]`,
        );
      }
      for (const r of visible.values()) {
        if (!node.opens(phone.device, r)) {
          w.fail('1-key', `${phone.device} can never open ${r.rev}`);
        }
      }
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
    const record = w.home.s.devices.get(device);
    if (!record || w.home.s.removedCollections.has(id)) continue;
    const has = Object.values(record.access).includes(id);
    if (gives && !has) {
      if (listed) w.count('access not given, but listed (10.1, case 4)');
      else w.fail('7-lost', `${device} lost ${id}, given by the admin`);
    } else if (!gives && has) {
      w.fail('7-back', `${device} has ${id}, taken by the admin`);
    }
  }
}

// --- Check 8: cleared conflicts --------------------------------------------

export interface Seen {
  readonly shown: ReadonlyMap<string, string>; // per collection
  readonly props: ReadonlyMap<string, Position | null>;
  readonly conflicts: ReadonlySet<string>;
  readonly tokens: ReadonlyMap<string, string>;
  /** What every phone would get with its token: names, or a full list. */
  readonly answers: ReadonlyMap<
    string,
    { id: string; names: readonly string[] | null }
  >;
}

/** Everything an app can get from Home now. */
export function seenByApps(w: World): Seen {
  const node = w.home;
  const shown = new Map<string, string>();
  const props = new Map<string, Position | null>();
  const tokens = new Map<string, string>();
  const conflicts = new Set<string>();
  const answers = new Map<
    string,
    { id: string; names: readonly string[] | null }
  >();
  for (const id of node.s.held.keys()) {
    const v = node.view(id);
    const etags = [...v.visible.values()].map((r) =>
      `${r.name}=${r.rev}~${r.replaces.join('')}`
    );
    shown.set(id, sorted(etags));
    props.set(id, v.props?.rev ?? null);
    tokens.set(id, JSON.stringify(node.token(id)));
    for (const name of node.s.held.get(id)!.keys()) {
      const { shown, candidates } = node.choice(id, name);
      for (const c of candidates) if (c !== shown) conflicts.add(c.rev);
    }
    for (const h of v.hidden) conflicts.add(h.rev);
  }
  for (const phone of w.phones) {
    for (const [path, { token }] of phone.paths) {
      if (!token) continue;
      const names = node.changes(token.id, token as Token);
      answers.set(`${phone.index} ${path}`, { id: token.id, names });
    }
  }
  return { shown, props, conflicts, tokens, answers };
}

/**
 * Accepted with amendment 38: a forged event names the properties that are
 * shown. While it is there that has no effect. Once it is cleared its mark names
 * them, and then the other ones in conflict with them are shown.
 */
function namedByLie(w: World, id: string, props: Position): boolean {
  return [...w.home.s.cleared.get(id)?.keys() ?? []].some((rev) => {
    const { kind, marks } = w.truth.get(rev)!;
    return kind !== 'props' && marks.includes(props);
  });
}

/** Clearing at Home: apps get the same as before, and conflicts only go. */
export function checkClearing(w: World, before: Seen): void {
  const after = seenByApps(w);
  const others = new Set<string>();
  for (const [id, old] of before.props) {
    const now = after.props.get(id);
    if (now === old) continue;
    if (now && old && namedByLie(w, id, old)) {
      others.add(id);
      w.count('other properties after a forged event was cleared');
    } else w.fail('8-props', `${id}: ${old}, then ${now}`);
  }
  for (const what of ['shown', 'tokens'] as const) {
    for (const [id, old] of before[what]) {
      if (what === 'tokens' && others.has(id)) continue;
      const now = after[what].get(id);
      if (now !== old) w.fail(`8-${what}`, `${id}: ${old}, then ${now}`);
    }
  }
  for (const rev of after.conflicts) {
    if (!before.conflicts.has(rev)) w.fail('8-new-conflict', rev);
  }
  for (const [who, { id, names: old }] of before.answers) {
    if (others.has(id)) continue;
    const now = after.answers.get(who)!.names;
    if (now === null && old !== null) {
      // A phone away since before the version was hidden lists everything once.
      if (old.length === 0) w.fail('8-token', `phone${who} is refused`);
      w.count('token older than a cleared name');
    } else if (sorted(now ?? []) !== sorted(old ?? [])) {
      w.fail('8-changes', `phone${who}: [${old}], then [${now}]`);
    }
  }
}

/** A node learns of a cleared version: what beats it must be there too. */
export function checkCleared(w: World, node: Node, rev: Position): void {
  const { cleared, id } = w.truth.get(rev)!;
  if (!cleared || node.s.removedCollections.has(id)) return;
  if (node.role === 'facade') cleared.atFacade = true;
  const peer = w.node(node.peer);
  // If the winner was cleared later, this node may not know that yet. If the
  // peer has none either, the object was deleted and is expired.
  const all = winnersOver(w, rev);
  const known = all.some((p) =>
    hasOrFollows(node, id, p) || continued(w, p, rev)
  );
  if (known) return;
  if (all.some((p) => hasOrFollows(peer, id, p)) || !ended(w, all)) {
    w.fail('8-winner', `${node.role} clears ${rev} without ${all}`);
  } else w.count('cleared version of an expired deletion');
}

/** What beat it. If that, or an edit of it, was cleared: what beat that. */
function winnersOver(w: World, rev: Position): Position[] {
  const all = new Set(w.truth.get(rev)!.cleared!.winners);
  const cleared = [...w.truth.values()].filter((t) => t.cleared);
  for (const winner of all) { // also those that are added meanwhile
    for (const t of cleared) {
      if (t.rev !== winner && !t.knew.has(winner)) continue;
      for (const p of t.cleared!.winners) if (p !== rev) all.add(p);
    }
  }
  return [...all];
}

/** This node has it, or something that replaces it. */
function hasOrFollows(node: Node, id: string, rev: Position): boolean {
  return [...node.s.held.get(id)?.values() ?? []].flat()
    .some((r) => r.rev === rev || r.replaces.includes(rev));
}

/**
 * 7.3: it was hidden behind another name, and somebody who knew neither wrote
 * another event under that name. Its winner is a listed conflict now, or was one
 * and is cleared too.
 */
function beatenLater(node: Node, w: World, rev: Position): boolean {
  const lost = w.truth.get(rev)!;
  const all = winnersOver(w, rev).map((p) => w.truth.get(p)!);
  const over = all.filter((t) => t.uid === lost.uid && t.name !== lost.name);
  return over.some(({ id, name, rev: winner }) => {
    if (all.some((t) => t.name === name && t.uid !== lost.uid)) return true;
    const { shown, conflicts } = node.choice(id, name);
    return shown !== null && conflicts.some((c) => c.rev === winner) &&
      !w.truth.get(shown.rev)!.knew.has(rev);
  });
}

/**
 * Not lost, or only after the clean-up had removed it because of its age. A
 * cleared one counts as long as Home has its mark, also if it was lost itself.
 */
function wasTrue(w: World, t: Truth): boolean {
  const marked = w.home.s.cleared.get(t.id)?.has(t.rev) ?? false;
  return !gone(t) || (t.expired || marked) && !t.invalid;
}

/**
 * A backup without it was put back, and the Facade had removed it because of
 * its age. So nobody knows of it.
 */
function forgotten(t: Truth): boolean {
  return t.missing !== null && t.cleaned;
}

/** One of them was deleted by somebody more than 180 days ago. */
function ended(w: World, revs: readonly Position[]): boolean {
  return [...w.truth.values()].some((t) =>
    t.kind === 'deleted' && wasTrue(w, t) && w.clock - t.written >= KEEP &&
    revs.some((p) => t.knew.has(p))
  );
}

/** Something that did not know `rev` ended or replaced its winner. */
function continued(w: World, winner: Position, rev: Position): boolean {
  for (const t of w.truth.values()) {
    if (wasTrue(w, t) && t.knew.has(winner) && !t.knew.has(rev)) return true;
  }
  return false;
}

/**
 * This version, or one built on it, is cleared at this node, and what beat it
 * has another name (7.3) or was ended by somebody who did not know it.
 */
function endedByClearing(w: World, node: Node, t: Truth): boolean {
  const memory = ![50, 51].includes(w.mutation);
  for (const [rev, c] of w.truth) {
    if (memory && !node.s.cleared.get(t.id)?.has(rev)) continue;
    if (!c.cleared || c !== t && !c.knew.has(t.rev)) continue;
    for (const winner of winnersOver(w, rev)) {
      if (w.truth.get(winner)!.name !== c.name) return true;
      if (continued(w, winner, rev)) return true;
    }
  }
  return false;
}

/** With the cleared version still there, would apps see something else? */
function checkSameAsBefore(w: World, node: Node): void {
  for (const [id, all] of node.s.cleared) {
    const held = [...node.s.held.get(id)?.values() ?? []].flat();
    const back: Revision[] = [];
    for (const rev of all.keys()) {
      const { cleared } = w.truth.get(rev)!;
      // A later edit that knew it would have replaced it.
      const known = [...w.truth.values()]
        .some((t) => wasTrue(w, t) && !forgotten(t) && t.knew.has(rev));
      if (cleared && !known) back.push(cleared.revision);
    }
    const marks = new Set([...held, ...back].flatMap((r) => r.replaces));
    const names = Map.groupBy([...held, ...back], (r) => r.name);
    const shown = [...names.values()].map((l) =>
      l[0].kind === 'props'
        ? chooseProps(l, new Set()).shown
        : choose(l, marks).shown
    )
      .filter((r) => r !== null);
    const { visible, props } = view(shown);
    const now = node.view(id);
    const pairs: [Revision | null | undefined, Revision | null | undefined][] =
      [
        [props, now.props],
        ...[...new Set([...visible.keys(), ...now.visible.keys()])].map((
          name,
        ) =>
          [visible.get(name), now.visible.get(name)] as [Revision, Revision]
        ),
      ];
    for (const [then, is] of pairs) {
      if (then?.rev === is?.rev) continue;
      if (
        back.some((r) =>
          winnersOver(w, r.rev).some((win) => continued(w, win, r.rev))
        )
      ) w.count('cleared version would be back after a later edit');
      else if (back.some((r) => beatenLater(node, w, r.rev))) {
        w.count('cleared version would be back, its winner is a conflict now');
      } else if (is && back.some((r) => newUnderName(w, is, r))) {
        w.count('another event has the name of a cleared one now');
      } else if (
        is?.kind === 'props' && then && namedByLie(w, id, then.rev)
      ) {
        w.count('other properties since a forged event was cleared');
      } else {
        w.fail('8-differs', `${node.role} shows ${is?.rev}, not ${then?.rev}`);
      }
    }
  }
}

/**
 * 7.3: the cleared version was hidden, and this one, under the same name, came
 * to Home only after that.
 */
function newUnderName(w: World, r: Revision, cleared: Revision): boolean {
  const { others } = w.truth.get(cleared.rev)!.cleared!;
  const hidden = winnersOver(w, cleared.rev)
    .some((p) => w.truth.get(p)!.name !== cleared.name);
  return hidden && r.name === cleared.name && !others.has(r.rev);
}

function checkNothingLeft(w: World, node: Node): void {
  for (const [id, all] of node.s.cleared) {
    for (const list of node.s.held.get(id)?.values() ?? []) {
      for (const r of list) {
        if (all.has(r.rev)) w.fail('8-held', `${r.rev} at ${node.role}`);
      }
    }
    const left = node.leftOver(id);
    if (left.length > 0) w.fail('8-left', `${left} at ${node.role}`);
  }
}

/**
 * The history is never shorter than 180 days (7.4, row 3): the clean-up removes
 * a version only when both nodes have had it, and something newer, for that long.
 * The newer one may be cleared by now. A deletion can go by itself (row 4), and
 * properties only because of newer properties.
 */
export function checkNotTooEarly(w: World, node: Node, rev: Position): void {
  const t = w.truth.get(rev)!;
  if (node.s.cleared.get(t.id)?.has(rev)) return;
  const old = ({ met }: Truth) => met !== null && w.clock - met >= KEEP;
  const newer = [...w.truth.values()]
    .filter((s) => s.knew.has(rev) || s.marks.includes(rev)) // forged ones
    .filter(({ kind }) => t.kind !== 'props' || kind === 'props');
  if (old(t) && (t.kind === 'deleted' || newer.some(old))) return;
  w.fail('10-early', `${rev} leaves the history of ${node.role} too early`);
}

/** Refused edits: what Home has confirmed is not kept at the Facade. */
function checkRefused(w: World): void {
  const left = [...w.facade.s.refusedEdits.keys()];
  if (left.length > 0) w.fail('9-left', `${left} at the Facade`);
}

/** Once both nodes knew, no backup of Home can bring it back. */
function checkNeverBack(w: World): void {
  for (const node of [w.home, w.facade]) {
    for (const { rev } of node.heldNow()) {
      if (w.truth.get(rev)!.cleared?.atFacade) {
        w.fail('8-back', `${rev} is back at ${node.role}`);
      }
    }
  }
}

function checkConflictsCleared(w: World): void {
  if (w.paired) checkNeverBack(w);
  const nodes = w.paired ? [w.home, w.facade] : [w.home];
  for (const node of nodes) checkSameAsBefore(w, node);
  if (w.paired) checkRefused(w);
  for (const node of nodes) node.cleanUp();
  if (w.paired) checkSameState(w);
  for (const node of nodes) checkNothingLeft(w, node);
}

export function checkSettled(w: World): void {
  if (w.paired) {
    checkSameState(w);
    checkCuts(w);
  }
  checkAcknowledged(w);
  checkPhones(w);
  checkAccess(w);
  for (const device of w.removedDevices) {
    for (const node of w.paired ? [w.home, w.facade] : [w.home]) {
      if (node.s.devices.has(device)) {
        w.fail('3', `${device} still has access at ${node.role}`);
      }
    }
  }
  if (w.config.clears) checkConflictsCleared(w);
}
