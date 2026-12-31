// Check 8: conflicts that Home has deleted (7.5). Moved from the model of the protocol. Every exception is proved for
// the version concerned, from its own history.
import type { Id, Position } from '#altay/contract/ids.ts';
import { choose, type Held as Ranked } from '#altay/store/choose.ts';
import { type Database, rows } from '#altay/store/database.ts';
import { isAccepted, parseToken, tokenOf } from '#altay/store/token.ts';
import { linkedNames } from '../store/linked-names.ts';
import { type Held, type Picture, PROPS, type SimNode } from './node.ts';
import { KEEP, type Truth, type World } from './world.ts';

const sorted = (list: Iterable<string>) => [...list].sort().join(' ');

const nodesOf = (w: World) => w.paired ? [w.home, w.facade] : [w.home];

const heldIn = (node: SimNode, id: Id): Held[] =>
  [...node.picture.held.get(id)?.values() ?? []].flat();

/** Everything an app can get from Home now. */
export type Seen = {
  /** Per collection. */
  shown: Map<Id, string>;
  props: Map<Id, Position | null>;
  tokens: Map<Id, string>;
  conflicts: Set<Position>;
  /** What every phone would get with its token: the names that changed, or `null` for a full list. */
  answers: Map<string, { id: Id; answer: string | null }>;
};

export function seenByApps(w: World): Seen {
  const node = w.home;
  const { store } = node;
  const seen: Seen = {
    shown: new Map(),
    props: new Map(),
    tokens: new Map(),
    conflicts: new Set(),
    answers: new Map(),
  };
  node.look((db) => {
    for (const [id, names] of node.picture.held) {
      const { props, visible, hidden } = node.view(id);
      const etags = [...visible.values()]
        .map(({ name, rev, replaces }) =>
          `${name}=${rev}~${replaces.join('')}`
        );
      seen.shown.set(id, sorted(etags));
      seen.props.set(id, props?.rev ?? null);
      seen.tokens.set(id, JSON.stringify(tokenOf(store, db, id)));
      for (const { rev } of hidden) seen.conflicts.add(rev);
      for (const name of names.keys()) {
        const { conflicts } = node.choice(id, name);
        for (const { rev } of conflicts) seen.conflicts.add(rev);
      }
    }
    for (const { index, paths } of w.phones) {
      for (const [path, { id, token }] of paths) {
        if (id === null || token === null) continue;
        const answer = changesSince(node, db, id, token);
        seen.answers.set(`${index} ${path}`, { id, answer });
      }
    }
  });
  return seen;
}

function changesSince(
  { store }: SimNode,
  db: Database,
  id: Id,
  text: string,
): string | null {
  const token = parseToken(text)!;
  if (!isAccepted(store, db, id, token)) return null;
  type Changed = { object: string; visible: 0 | 1; holder: Position | null };
  const changed = rows<Changed>(
    db,
    `SELECT object, visible, holder FROM objects
     WHERE collection = ? AND pos > ?`,
    id,
    token.pos,
  );
  // Nobody can tell the name then.
  if (changed.some((one) => !one.visible && one.holder === null)) return null;
  return sorted(changed.map(({ object }) => object));
}

/**
 * Accepted with amendment 38: a forged event names the properties that are shown. While it is there that has no effect.
 * Once it is deleted as a conflict its mark names them, and then the other ones in conflict with them are shown.
 */
function wereNamedByLie(w: World, id: Id, props: Position): boolean {
  const { mark } = w.truth.get(props)!;
  return [...w.home.picture.cleared.get(id)?.keys() ?? []].some((rev) => {
    const { kind, names } = w.truth.get(rev)!;
    return kind !== 'props' && names.has(mark);
  });
}

/** Home deletes conflicts: apps get the same as before, and conflicts only go. */
export function checkClearing(w: World, before: Seen): void {
  const after = seenByApps(w);
  const others = new Set<Id>();
  for (const [id, old] of before.props) {
    const now = after.props.get(id);
    if (now === old) continue;
    if (now && old && wereNamedByLie(w, id, old)) {
      others.add(id);
      w.count('other properties after a forged event was deleted');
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
  for (const [who, { id, answer: old }] of before.answers) {
    const now = after.answers.get(who)!.answer;
    if (now === old || others.has(id)) continue;
    if (now !== null) {
      w.fail('8-changes', `phone${who}: [${old}], then [${now}]`);
      continue;
    }
    // A phone away since before the version was hidden lists everything once.
    if (old === '') w.fail('8-token', `phone${who} is refused`);
    w.count('token older than a deleted name');
  }
}

/** A node learns of a deleted version: what beats it must be there too. */
export function checkCleared(w: World, node: SimNode, rev: Position): void {
  const { cleared, id } = w.truth.get(rev)!;
  if (cleared === null) return w.fail('8-never', `${rev} was no conflict`);
  if (node.picture.removedCollections.has(id)) return;
  if (node.role === 'facade') cleared.atFacade = true;
  const peer = w.node(node.role === 'home' ? 'facade' : 'home');
  // If the winner was deleted later, this node may not know that yet. If the peer has none either, somebody deleted
  // the object, and that is expired.
  const all = winnersOver(w, rev);
  const isKnown = all.some((one) =>
    hasOrFollows(w, node, one) || continued(w, one, rev)
  );
  if (isKnown) return;
  if (all.some((one) => hasOrFollows(w, peer, one)) || !ended(w, all)) {
    w.fail('8-winner', `${node.role} deletes ${rev} without ${all}`);
  } else w.count('deleted conflict of an expired deletion');
}

/** What beat it. If that, or an edit of it, was deleted as a conflict: what beat that. */
function winnersOver(w: World, rev: Position): Position[] {
  const all = new Set(w.truth.get(rev)!.cleared!.winners);
  const cleared = [...w.truth.values()].filter((t) => t.cleared !== null);
  for (const winner of all) { // also those that are added meanwhile
    for (const t of cleared) {
      if (t.rev !== winner && !t.knew.has(winner)) continue;
      for (const one of t.cleared!.winners) if (one !== rev) all.add(one);
    }
  }
  return [...all];
}

/** This node has it, or something that replaces it. */
function hasOrFollows(w: World, node: SimNode, rev: Position): boolean {
  const { id, mark } = w.truth.get(rev)!;
  return heldIn(node, id)
    .some((one) => one.rev === rev || one.replaces.includes(mark));
}

/**
 * Not lost, or only after the clean-up had removed it because of its age. A deleted conflict counts as long as Home has
 * its mark, also if the version itself was lost.
 */
function wasTrue(w: World, t: Truth): boolean {
  if (t.invalid || t.unreadable) return false;
  const isMarked = w.home.picture.cleared.get(t.id)?.has(t.rev) ?? false;
  return t.lost === null || t.expired || isMarked;
}

/** A backup without it was put back, and the Facade had removed it because of its age. So nobody knows of it. */
const isForgotten = (t: Truth) => t.missing !== null && t.cleaned;

/** One of them was deleted by somebody more than 180 days ago. */
function ended(w: World, revs: readonly Position[]): boolean {
  return [...w.truth.values()].some((t) =>
    t.kind === 'deleted' && wasTrue(w, t) && w.clock - t.written >= KEEP &&
    revs.some((rev) => t.knew.has(rev))
  );
}

/** Something that did not know `rev` ended or replaced its winner. */
function continued(w: World, winner: Position, rev: Position): boolean {
  return [...w.truth.values()].some((t) =>
    wasTrue(w, t) && t.knew.has(winner) && !t.knew.has(rev)
  );
}

/**
 * This version, or one built on it, was deleted as a conflict here, and what beat it has another name (7.3) or was
 * ended by somebody who did not know it.
 */
export function endedByClearing(w: World, node: SimNode, t: Truth): boolean {
  for (const rev of node.picture.cleared.get(t.id)?.keys() ?? []) {
    const c = w.truth.get(rev)!;
    if (c.cleared === null || c !== t && !c.knew.has(t.rev)) continue;
    for (const winner of winnersOver(w, rev)) {
      if (w.truth.get(winner)!.name !== c.name) return true;
      if (continued(w, winner, rev)) return true;
    }
  }
  return false;
}

/**
 * 7.3: it was hidden behind another name, and somebody who knew neither wrote another event under that name. Its winner
 * is a listed conflict now, or was one and is deleted too.
 */
function beatenLater(w: World, node: SimNode, rev: Position): boolean {
  const lost = w.truth.get(rev)!;
  const all = winnersOver(w, rev).map((one) => w.truth.get(one)!);
  const over = all.filter((t) => t.uid === lost.uid && t.name !== lost.name);
  return over.some(({ id, name, rev: winner }) => {
    if (all.some((t) => t.name === name && t.uid !== lost.uid)) return true;
    const { shown, conflicts } = node.choice(id, name);
    return shown !== null && conflicts.some((one) => one.rev === winner) &&
      !w.truth.get(shown.rev)!.knew.has(rev);
  });
}

/** 7.3: the deleted version was hidden, and this one, under the same name, came to Home only after that. */
function newUnderName(w: World, now: Held, cleared: Held): boolean {
  const { others } = w.truth.get(cleared.rev)!.cleared!;
  const wasHidden = winnersOver(w, cleared.rev)
    .some((one) => w.truth.get(one)!.name !== cleared.name);
  return wasHidden && now.name === cleared.name && !others.has(now.rev);
}

type Named = Held & Ranked;
const named = (one: Held): Named => ({ ...one, object: one.name });

/** With the deleted versions still there, would apps see something else? */
function checkSameAsBefore(w: World, node: SimNode): void {
  for (const [id, all] of node.picture.cleared) {
    const back: Held[] = [];
    for (const rev of all.keys()) {
      const { cleared } = w.truth.get(rev)!;
      // A later edit that knew it would have replaced it.
      const isKnown = [...w.truth.values()]
        .some((t) => wasTrue(w, t) && !isForgotten(t) && t.knew.has(rev));
      if (cleared !== null && !isKnown) back.push(cleared.revision);
    }
    const held = heldIn(node, id);
    const then = choose([...held, ...back].map(named)).visible;
    const { visible, props } = node.view(id);
    const now = new Map(visible);
    if (props !== null) now.set(props.name, props);
    const winners = back.flatMap(({ rev }) => winnersOver(w, rev))
      .map((rev) => w.truth.get(rev)!)
      .map(({ name, uid: uidTag }) => ({ name, uidTag }));
    for (const name of new Set([...then.keys(), ...now.keys()])) {
      const [old, is] = [then.get(name), now.get(name)];
      if (old?.rev === is?.rev) continue;
      // Something that has nothing to do with this name explains nothing.
      const names = linkedNames(name, [...held, ...back, ...winners]);
      const mine = back.filter((one) => names.has(one.name));
      const isContinued = mine.some(({ rev }) =>
        winnersOver(w, rev).some((one) => continued(w, one, rev))
      );
      if (isContinued) {
        w.count('deleted conflict would be back after a later edit');
      } else if (mine.some(({ rev }) => beatenLater(w, node, rev))) {
        w.count('deleted conflict would be back, its winner is one now');
      } else if (is && mine.some((one) => newUnderName(w, is, one))) {
        w.count('another event has the name of a deleted conflict now');
      } else if (
        name === PROPS && is && old && wereNamedByLie(w, id, old.rev)
      ) {
        w.count('other properties since a forged event was deleted');
      } else {
        const what = `${node.role} shows ${is?.rev}, not ${old?.rev}`;
        w.fail('8-differs', `${name}: ${what}`);
      }
    }
  }
}

/** Once both nodes knew, no backup of Home can bring it back. */
function checkNeverBack(w: World): void {
  for (const node of [w.home, w.facade]) {
    for (const id of node.picture.held.keys()) {
      for (const { rev } of heldIn(node, id)) {
        if (w.truth.get(rev)!.cleared?.atFacade) {
          w.fail('8-back', `${rev} is back at ${node.role}`);
        }
      }
    }
  }
}

/** At rest, before the clean-up. */
export function checkConflictsCleared(w: World): void {
  if (w.paired) checkNeverBack(w);
  for (const node of nodesOf(w)) checkSameAsBefore(w, node);
}

/**
 * After the clean-up of both nodes: no deleted conflict, and nothing that it had replaced long ago. Properties only leave
 * because of newer ones (7.4).
 */
export function checkNothingLeft(w: World): void {
  for (const node of nodesOf(w)) {
    for (const [id, all] of node.picture.cleared) {
      for (const { rev } of heldIn(node, id)) {
        if (all.has(rev)) w.fail('8-held', `${rev} at ${node.role}`);
      }
    }
    const old = node.look((db) =>
      rows<{ rev: Position }>(
        db,
        `SELECT r.rev FROM revisions r
         JOIN cleared_marks m ON m.collection = r.collection AND m.mark = r.mark
         WHERE r.place = 'held' AND r.kind <> 'props'
           AND r.shared <= ?1 AND m.since <= ?1`,
        node.clock() - KEEP,
      )
    );
    for (const { rev } of old) w.fail('8-left', `${rev} at ${node.role}`);
  }
}

/**
 * The history is never shorter than 180 days (7.4, row 3), whatever a Facade says that was taken over: a commit removes a
 * version only when both nodes have had it, and something newer, for so long. The newer one can be deleted by now. A
 * deletion can go by itself (row 4), and properties only because of newer properties. Not after a removal of the
 * calendar, or when Home rejected it.
 */
export function checkNotTooEarly(
  w: World,
  node: SimNode,
  before: Picture,
): void {
  const { cleared, removedCollections } = node.picture;
  const isOld = ({ met }: Truth) => met !== null && w.clock - met >= KEEP;
  for (const [id, names] of before.held) {
    if (removedCollections.has(id)) continue;
    const left = new Set(heldIn(node, id).map(({ rev }) => rev));
    for (const { rev } of [...names.values()].flat()) {
      const t = w.truth.get(rev)!;
      const isRejected = t.invalid || t.unreadable;
      if (left.has(rev) || isRejected || cleared.get(id)?.has(rev)) continue;
      const newer = [...w.truth.values()].filter((one) =>
        (one.knew.has(rev) || one.names.has(t.mark)) &&
        (t.kind !== 'props' || one.kind === 'props')
      );
      if (isOld(t) && (t.kind === 'deleted' || newer.some(isOld))) continue;
      w.fail('10-early', `${rev} leaves the history of ${node.role} too early`);
    }
  }
}
