// Sealing and opening revisions. See the Home-Facade API, sections 5.2 and 5.3.
import type { Id, Mark, Position } from '#altay/contract/ids.ts';
import type { Plain, Revision } from '#altay/contract/revision.ts';
import { MAX_ITEM_BYTES } from '#altay/contract/vault.ts';
import { revisionData, type RevisionFields } from './associated.ts';
import type { Bytes } from './bytes.ts';
import { type Limits, pad, seal, unpad, unseal } from './envelope.ts';
import { opening } from './errors.ts';
import { readPlain, writePlain } from './header.ts';
import type { CollectionKeys } from './keys.ts';
import { tagsOf } from './tags.ts';

export const REVISION_LIMITS: Limits = {
  header: 64 * 1024,
  body: MAX_ITEM_BYTES,
};

/** What the store decides about a new revision. The rest follows from the content. */
export type Edit = {
  collection: Id;
  rev: Position;
  /** ID of the seal key to use: the newest one that is ready (section 6). */
  key: Id;
  replaces: Mark[];
  time: number;
};

export type Prepared = {
  fields: RevisionFields;
  associated: Bytes;
  plaintext: Bytes;
};

/** Everything of a revision except the encryption. Throws `TooLargeError` above the limits. */
export async function prepareRevision(
  index: CryptoKey,
  edit: Edit,
  plain: Plain,
): Promise<Prepared> {
  const plaintext = pad(writePlain(plain), REVISION_LIMITS);
  const { object, uidTag } = await tagsOf(index, plain);
  const fields: RevisionFields = {
    collection: edit.collection,
    object,
    rev: edit.rev,
    key: edit.key,
    replaces: [...edit.replaces],
    kind: plain.kind,
    time: edit.time,
    uidTag,
  };
  return { fields, associated: revisionData(fields), plaintext };
}

export async function sealRevision(
  keys: CollectionKeys,
  edit: Edit,
  plain: Plain,
): Promise<Revision> {
  const key = sealKey(keys, edit.key);
  const { fields, associated, plaintext } = await prepareRevision(
    keys.index,
    edit,
    plain,
  );
  return { ...fields, sealed: await seal(key, associated, plaintext) };
}

/** Also proves that `object` and `uidTag` belong to the content. Throws only `OpenError`. */
export function openRevision(
  keys: CollectionKeys,
  revision: Revision,
): Promise<Plain> {
  return opening(async () => {
    const plaintext = await unseal(
      sealKey(keys, revision.key),
      revisionData(revision),
      revision.sealed,
      REVISION_LIMITS,
    );
    const plain = readPlain(revision.kind, unpad(plaintext, REVISION_LIMITS));
    const { object, uidTag } = await tagsOf(keys.index, plain);
    if (object !== revision.object || uidTag !== revision.uidTag) {
      throw new TypeError('wrong tags');
    }
    return plain;
  });
}

function sealKey(keys: CollectionKeys, id: Id): CryptoKey {
  const key = keys.seals.get(id);
  if (key === undefined) throw new TypeError('no such key');
  return key;
}
