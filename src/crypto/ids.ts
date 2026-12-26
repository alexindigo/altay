// IDs, positions and marks. See the Home-Facade API, sections 3 and 4.
import type { Id, Mark, Position } from '#altay/contract/ids.ts';
import { randomBytes, sha256, toBase32, toUtf8 } from './bytes.ts';
import { encodeBase64Url } from '@std/encoding';

// 16 bytes are 128 bits, so the last of the 26 characters carries only three.
const ID = /^[a-z2-7]{25}[aeimquy4]$/;
const SEQ = /^(0|[1-9][0-9]{0,15})$/;
const MARK = /^[A-Za-z0-9_-]{12}$/;

/** For `node`, `run`, `account`, `device`, `collection`, `key`, `session` and `view`. */
export function newId(): Id {
  return toBase32(randomBytes(16));
}

/** Also true for `object` and `uidTag`, which have the same form. */
export function isId(text: string): text is Id {
  return ID.test(text);
}

export function formatPosition(run: Id, seq: number): Position {
  if (!isId(run) || !Number.isSafeInteger(seq) || seq < 0) {
    throw new TypeError('not a position');
  }
  return `${run}.${seq}`;
}

export function parsePosition(text: string): { run: Id; seq: number } | null {
  const run = text.slice(0, 26);
  const digits = text.slice(27);
  if (!isId(run) || text[26] !== '.' || !SEQ.test(digits)) return null;
  const seq = Number(digits);
  return Number.isSafeInteger(seq) ? { run, seq } : null;
}

export async function markOf(rev: Position): Promise<Mark> {
  if (parsePosition(rev) === null) throw new TypeError('not a position');
  const digest = await sha256(toUtf8(rev));
  return encodeBase64Url(digest.slice(0, 9));
}

export function isMark(text: string): text is Mark {
  return MARK.test(text);
}
