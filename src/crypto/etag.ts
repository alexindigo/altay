// The ETag names a revision and everything it replaces. See the Home-Facade API, section 4.
import type { Mark, Position } from '#altay/contract/ids.ts';
import { isMark, parsePosition } from './ids.ts';

export const MAX_REPLACES = 100;

const MARK_LENGTH = 12;

export type EtagContent = { rev: Position; replaces: Mark[] };

/** True for at most 100 marks, each well-formed. */
export function isReplaces(marks: readonly string[]): marks is Mark[] {
  return marks.length <= MAX_REPLACES && marks.every(isMark);
}

/** The complete header value, with its quotes. */
export function formatEtag(revision: EtagContent): string {
  if (parsePosition(revision.rev) === null || !isReplaces(revision.replaces)) {
    throw new TypeError('not a revision');
  }
  return `"${revision.rev}~${revision.replaces.join('')}"`;
}

/** `null` for everything that `formatEtag` cannot have made, also for weak ETags. */
export function parseEtag(etag: string): EtagContent | null {
  const inner = /^"([^"~]+)~([^"~]*)"$/.exec(etag);
  if (inner === null) return null;
  const [, rev, marks] = inner;
  if (parsePosition(rev) === null) return null;
  const replaces = splitMarks(marks);
  return replaces === null ? null : { rev, replaces };
}

function splitMarks(joined: string): Mark[] | null {
  if (joined.length > MAX_REPLACES * MARK_LENGTH) return null;
  const marks: string[] = [];
  for (let at = 0; at < joined.length; at += MARK_LENGTH) {
    marks.push(joined.slice(at, at + MARK_LENGTH));
  }
  return isReplaces(marks) ? marks : null;
}
