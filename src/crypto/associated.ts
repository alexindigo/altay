// The visible fields that a seal protects. See the Home-Facade API, sections 5.3 and 6.
// Every field is checked first, so no value can contain a line feed or look like another one.
import type { DeviceRecord, Revision } from '#altay/contract/revision.ts';
import { type Bytes, fromBase64, toUtf8 } from './bytes.ts';
import { isReplaces } from './etag.ts';
import { isId, parsePosition } from './ids.ts';

export type RevisionFields = Omit<Revision, 'sealed'>;
export type DeviceFields = Omit<DeviceRecord, 'keyring'>;

const KINDS = ['item', 'props', 'deleted'];

export function revisionData(revision: RevisionFields): Bytes {
  const { collection, object, rev, key, replaces, kind, time, uidTag } =
    revision;
  const valid = isIdText(collection) && isIdText(object) &&
    typeof rev === 'string' && parsePosition(rev) !== null && isIdText(key) &&
    Array.isArray(replaces) &&
    replaces.every((mark) => typeof mark === 'string') &&
    isReplaces(replaces) && KINDS.includes(kind) && isCount(time) &&
    (uidTag === null || (kind === 'item' && isIdText(uidTag)));
  if (!valid) throw new TypeError('malformed revision');
  return joinFields([
    'altay/v1/revision',
    collection,
    object,
    rev,
    key,
    replaces.join(','),
    kind,
    String(time),
    uidTag,
  ]);
}

export function keyringData(record: DeviceFields): Bytes {
  const { device, version, verifier } = record;
  const valid = isIdText(device) && isCount(version) &&
    typeof verifier === 'string' && fromBase64(verifier).length === 32;
  if (!valid) throw new TypeError('malformed device record');
  return joinFields(['altay/v1/keyring', device, String(version), verifier]);
}

function joinFields(fields: (string | null)[]): Bytes {
  return toUtf8(fields.map((field) => field || '-').join('\n'));
}

function isIdText(value: unknown): boolean {
  return typeof value === 'string' && isId(value);
}

function isCount(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
