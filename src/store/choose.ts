// Which version is shown. See the Home-Facade API, sections 7.2 and 7.3. Pure functions without keys:
// nodes that hold the same revisions get the same answer, whatever the order of arrival.
import type { Mark } from '#altay/contract/ids.ts';
import type { Revision } from '#altay/contract/revision.ts';

/** What rule 3 of section 7.2 compares. */
export type Ranked = Pick<Revision, 'kind' | 'time' | 'rev'>;

export type Held =
  & Ranked
  & Pick<Revision, 'object' | 'uidTag' | 'replaces'>
  & { mark: Mark };

export type Choice<T> = {
  /** The winner of each object. A deletion means that the object is gone for apps. */
  shown: Map<string, T>;
  /** What apps see: `shown` without deletions and without `hidden`. */
  visible: Map<string, T>;
  /** Items that give way to a better one with the same UID. */
  hidden: T[];
  /** Losing versions of an object that the web UI offers to restore. */
  conflicts: T[];
};

/** Positive when `a` wins over `b`. */
export function compareVersions(a: Ranked, b: Ranked): number {
  const live = Number(a.kind !== 'deleted') - Number(b.kind !== 'deleted');
  if (live !== 0) return live;
  if (a.time !== b.time) return a.time - b.time;
  if (a.rev === b.rev) return 0;
  return a.rev > b.rev ? 1 : -1;
}

export function best<T extends Ranked>(versions: Iterable<T>): T | null {
  let winner: T | null = null;
  for (const version of versions) {
    if (winner === null || compareVersions(version, winner) > 0) {
      winner = version;
    }
  }
  return winner;
}

/**
 * The revisions of one collection that no other of them replaces. `cleared` are the marks of deleted conflicts (7.5):
 * whatever they name stays replaced.
 */
export function candidatesOf<T extends Held>(
  held: readonly T[],
  cleared: Iterable<Mark> = [],
): T[] {
  const always = new Set<Mark>(cleared);
  const [byAny, byProps] = [new Set<Mark>(), new Set<Mark>()];
  for (const { mark, replaces, kind } of held) {
    for (const other of replaces) {
      if (other === mark) continue;
      byAny.add(other);
      if (kind === 'props') byProps.add(other);
    }
  }
  // Properties only by other ones, or a forged event could take them away.
  return held.filter(({ mark, kind }) =>
    !always.has(mark) && !(kind === 'props' ? byProps : byAny).has(mark)
  );
}

/** For all held revisions of one collection. */
export function choose<T extends Held>(
  held: readonly T[],
  cleared: Iterable<Mark> = [],
): Choice<T> {
  const candidates = candidatesOf(held, cleared);
  const shown = new Map<string, T>();
  for (const [object, versions] of Map.groupBy(candidates, (r) => r.object)) {
    shown.set(object, best(versions)!);
  }
  // Without properties a calendar would not exist, so one version of them always wins.
  const props = held.filter(({ kind }) => kind === 'props');
  if (props.length > 0 && !shown.has(props[0].object)) {
    shown.set(props[0].object, best(candidatesOf(props)) ?? best(props)!);
  }
  const conflicts = candidates.filter((version) =>
    version.kind !== 'deleted' && shown.get(version.object) !== version
  );
  return { shown, conflicts, ...chooseVisible(shown.values()) };
}

/** Section 7.3, for the shown revisions of one collection. */
export function chooseVisible<T extends Held>(
  shown: Iterable<T>,
): Pick<Choice<T>, 'visible' | 'hidden'> {
  const live = [...shown].filter(({ kind }) => kind !== 'deleted');
  const visible = new Map<string, T>();
  const hidden: T[] = [];
  const sameUid = Map.groupBy(live, ({ uidTag, rev }) => uidTag ?? rev);
  for (const versions of sameUid.values()) {
    const winner = best(versions)!;
    for (const version of versions) {
      if (version === winner) visible.set(version.object, version);
      else hidden.push(version);
    }
  }
  return { visible, hidden };
}
