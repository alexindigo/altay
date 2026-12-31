// Sections 3, 7.2 and 7.3 of the Home-Facade API. Pure functions, no node state.

export type Position = string; // "<run>.<seq>"
export type Cut = Position | null;
export type Kind = 'item' | 'props' | 'deleted';

/** Rule that is broken on purpose; the names are in mutations.test.ts. */
export type Mutation = number;

/** At most this many marks in `replaces` (5.3). */
export const MAX_MARKS = 100;

export interface Revision {
  readonly collection: string;
  readonly name: string; // stands for `object`, which is derived from it
  readonly rev: Position;
  readonly key: string; // ID of the seal root
  /** Marks. The model uses the position itself, so marks never collide. */
  readonly replaces: readonly Position[];
  readonly kind: Kind;
  readonly time: number;
  readonly uidTag: string | null;
  readonly body: number;
  readonly invalid: boolean; // Home will fail to verify it (section 9)
}

export interface Choice {
  shown: Revision | null;
  candidates: Revision[];
  conflicts: Revision[]; // losing items
}

export interface CollectionView {
  props: Revision | null;
  visible: Map<string, Revision>; // by name, without props
  hidden: Revision[]; // section 7.3
}

export function runOf(at: Position): string {
  return at.slice(0, at.lastIndexOf('.'));
}

export function seqOf(at: Cut): number {
  return at === null ? 0 : Number(at.slice(at.lastIndexOf('.') + 1));
}

/** Rule 3 of 7.2. Positive when `a` wins over `b`. */
export function compare(
  a: Revision,
  b: Revision,
  mutation: Mutation = 0,
): number {
  if (mutation !== 3) {
    const live = Number(a.kind !== 'deleted') - Number(b.kind !== 'deleted');
    if (live !== 0) return live;
  }
  if (a.time !== b.time) return a.time - b.time;
  if (mutation === 4) return 0; // the one that arrived first stays
  return a.rev < b.rev ? -1 : a.rev > b.rev ? 1 : 0;
}

export function best(
  revisions: readonly Revision[],
  mutation: Mutation = 0,
): Revision | null {
  let winner: Revision | null = null;
  for (const r of revisions) {
    if (winner === null || compare(r, winner, mutation) > 0) winner = r;
  }
  return winner;
}

/** Section 7.2 for one object; `marks` are those of the whole collection. */
export function choose(
  held: readonly Revision[],
  marks: ReadonlySet<Position>,
  mutation: Mutation = 0,
): Choice {
  const candidates = held.filter((r) => !marks.has(r.rev));
  const shown = best(candidates, mutation);
  const conflicts = candidates.filter((r) =>
    r !== shown && r.kind !== 'deleted'
  );
  return { shown, candidates, conflicts };
}

/**
 * 7.2 for the properties of one collection. Only other properties replace them,
 * or a cleared mark, and one of them always wins: without properties a calendar
 * does not exist, and apps would drop it. `cleared` are the marks of cleared
 * conflicts.
 */
export function chooseProps(
  held: readonly Revision[],
  cleared: ReadonlySet<Position>,
  mutation: Mutation = 0,
): Choice {
  const over = new Set(
    held.flatMap((r) => r.replaces.filter((p) => p !== r.rev)),
  );
  const last = held.filter((r) => !over.has(r.rev));
  const choice = choose(last, cleared, mutation);
  if (mutation === 79) return choice;
  const shown = choice.shown ?? best(last, mutation) ?? best(held, mutation);
  return { ...choice, shown };
}

/** Section 7.3 for the shown revisions of one collection. */
export function view(
  shown: readonly Revision[],
  mutation: Mutation = 0,
): CollectionView {
  const out: CollectionView = { props: null, visible: new Map(), hidden: [] };
  const byUid = new Map<string, Revision>();
  for (const r of shown) {
    if (r.kind === 'deleted') continue;
    if (r.kind === 'props') {
      out.props = r;
    } else if (r.uidTag === null) {
      out.visible.set(r.name, r);
    } else {
      const other = byUid.get(r.uidTag);
      if (!other) {
        byUid.set(r.uidTag, r);
      } else if (compare(r, other, mutation) > 0) {
        out.hidden.push(other);
        byUid.set(r.uidTag, r);
      } else {
        out.hidden.push(r);
      }
    }
  }
  for (const r of byUid.values()) out.visible.set(r.name, r);
  return out;
}

/** 5.3: the directly replaced ones first, then older ones, at most 100. */
export function marksFor(direct: readonly Revision[]): Position[] {
  const out = new Set<Position>();
  for (const r of direct) out.add(r.rev);
  for (const r of direct) for (const p of r.replaces) out.add(p);
  return [...out].slice(0, MAX_MARKS);
}
