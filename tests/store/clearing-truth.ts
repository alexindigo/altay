// What must be true about deleted conflicts, from everything that was ever written. As check 8 of the protocol model.
import { assert } from '@std/assert';
import type { Position } from '#altay/contract/ids.ts';
import { choose, type Held } from '#altay/store/choose.ts';
import { linkedNames } from './linked-names.ts';
import { heldIn } from './setup.ts';
import {
  choiceAt,
  count,
  type Known,
  nodeAt,
  type Side,
  type World,
} from './clearing-world.ts';

/** Was `a` written by somebody who knew `b`? */
const knew = (a: Held, b: Held): boolean => a.replaces.includes(b.mark);

const knownTo = ({ known }: World, rev: Position): Known => known.get(rev)!;

/** What was shown instead. If that, or an edit of it, was deleted as a conflict too: what was shown instead of that. */
function winnersOver(world: World, rev: Position): Known[] {
  const all = new Set(world.deleted.get(rev)!.winners);
  for (const winner of all) { // also those that are added meanwhile
    for (const [other, { winners }] of world.deleted) {
      const follows = other === winner ||
        knew(knownTo(world, other), knownTo(world, winner));
      if (follows) { for (const one of winners) if (one !== rev) all.add(one); }
    }
  }
  return [...all].map((one) => knownTo(world, one));
}

/** Did somebody who did not know the deleted version replace what had won? */
function continued(world: World, winner: Known, lost: Known): boolean {
  return [...world.known.values()].some((one) =>
    one.gone !== 'lost' && knew(one, winner) && !knew(one, lost)
  );
}

const hasOrFollows = (held: readonly Held[], winner: Known): boolean =>
  held.some((one) => one.rev === winner.rev || knew(one, winner));

/** The Facade deletes a conflict: it must have what is shown instead, because that comes earlier in the log. */
export async function requireWinner(
  world: World,
  rev: Position,
): Promise<void> {
  if (!world.deleted.has(rev)) return;
  const lost = knownTo(world, rev);
  const { id } = world.entry;
  const [here, there] = await Promise.all((['facade', 'home'] as const).map(
    (side) => nodeAt(world, side).read((db) => heldIn(db, id)),
  ));
  const winners = winnersOver(world, rev);
  const isFine = winners.some((one) =>
    hasOrFollows(here, one) || continued(world, one, lost)
  );
  if (isFine) return;
  const atHome = winners.some((one) => hasOrFollows(there, one));
  assert(!atHome, 'the public server deletes a conflict without its winner');
  count(world, 'winners that the clean-up had removed');
}

/** 7.3: what won under another name is a listed conflict now, or was one and is deleted too. */
async function isBeatenLater(
  world: World,
  side: Side,
  lost: Known,
): Promise<boolean> {
  const all = winnersOver(world, lost.rev);
  const { shown, conflicts } = await choiceAt(world, side);
  return all.some((winner) => {
    const { object, uidTag, rev } = winner;
    if (uidTag !== lost.uidTag || object === lost.object) return false;
    const others = all.some((one) =>
      one.object === object && one.uidTag !== lost.uidTag
    );
    if (others) return true;
    const now = shown.get(object);
    return now !== undefined && conflicts.some((one) => one.rev === rev) &&
      !knew(now, lost);
  });
}

/** 7.3: the deleted one was hidden, and this one took its name afterwards. */
function isNewUnderName(world: World, now: Held, lost: Known): boolean {
  const wasHidden = winnersOver(world, lost.rev)
    .some(({ object }) => object !== lost.object);
  return wasHidden && now.object === lost.object &&
    !world.deleted.get(lost.rev)!.others.has(now.rev);
}

/** With the deleted versions put back, apps would see the same, unless a later edit explains it. */
export async function requireSameWithThem(
  world: World,
  side: Side,
): Promise<void> {
  const { id } = world.entry;
  const held = await nodeAt(world, side).read((db) => heldIn(db, id));
  const all = [...world.known.values()];
  const back = [...world.deleted.keys()]
    .map((rev) => knownTo(world, rev))
    // A later edit that knew it would have replaced it, if anybody knows of that one.
    .filter((lost) =>
      !all.some((t) => t.gone !== 'lost' && !t.isForgotten && knew(t, lost))
    );
  const then = choose([...held, ...back]).visible;
  const now = (await choiceAt(world, side)).visible;
  const winners = back.flatMap(({ rev }) => winnersOver(world, rev));
  const versions = [...held, ...back, ...winners]
    .map(({ object, uidTag }) => ({ name: object, uidTag }));
  for (const object of new Set([...then.keys(), ...now.keys()])) {
    const is = now.get(object);
    if (then.get(object)?.rev === is?.rev) continue;
    // Something that has nothing to do with this name explains nothing.
    const names = linkedNames(object, versions);
    const mine = back.filter((lost) => names.has(lost.object));
    const isContinued = mine.some((lost) =>
      winnersOver(world, lost.rev).some((one) => continued(world, one, lost))
    );
    if (isContinued) count(world, 'would be back after a later edit');
    else if (await someOf(mine, (lost) => isBeatenLater(world, side, lost))) {
      count(world, 'would be back, its winner is a conflict now');
    } else if (
      is !== undefined && mine.some((lost) => isNewUnderName(world, is, lost))
    ) count(world, 'another event has its name now');
    else throw new Error(`apps would see something else at ${side}`);
  }
}

async function someOf<T>(
  all: readonly T[],
  test: (one: T) => Promise<boolean>,
): Promise<boolean> {
  for (const one of all) if (await test(one)) return true;
  return false;
}
